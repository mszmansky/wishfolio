// DynamoDB data layer (single-table design).
//
//   PK = LIST#<listId>
//     SK = META                      title, occasion, date, notes, owners, share code
//     SK = ITEM#<itemId>             a gift: name, link, price, quantity, priority, notes
//     SK = COUNT#<itemId>            how many of the item are reserved or bought (never sent to owners)
//     SK = RES#<itemId>#<sub>        one buyer's reservation of an item (never sent to owners)
//     SK = MEMBER#<sub>              someone on the list: role owner or buyer
//
//   PK = USER#<Cognito sub>
//     SK = PROFILE                   name, email
//     SK = LIST#<listId>             the lists this person owns or shops for (role)
//
//   PK = SHARE#<code>, SK = SHARE    share link code -> listId
//   PK = EMAIL#<email>, SK = OWNINV#<listId>   co-owner invitation waiting for that person's next sign-in
//
// Reservations are written in a transaction with the item's COUNT record, so two buyers can't
// reserve more than the quantity wanted.

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand, BatchWriteCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';

export const listPk = (id) => `LIST#${id}`;
export const userPk = (sub) => `USER#${sub}`;
export const sharePk = (code) => `SHARE#${code}`;
export const emailPk = (email) => `EMAIL#${email}`;

/** Thrown when a reservation would go over the quantity wanted. */
export class SoldOutError extends Error {
  constructor() { super('Not enough of this gift left to reserve'); this.name = 'SoldOutError'; }
}

/** Thrown when the buyer's reservation changed since it was read (e.g. two taps at once). */
export class ChangedError extends Error {
  constructor() { super('This reservation just changed'); this.name = 'ChangedError'; }
}

// The reservation must still be what the caller read: absent, or holding previousQty.
const unchanged = (previousQty) => (previousQty
  ? { ConditionExpression: 'qty = :prev', ExpressionAttributeValues: { ':prev': previousQty } }
  : { ConditionExpression: 'attribute_not_exists(PK)' });

export function createDynamoRepo({ tableName, client } = {}) {
  const doc = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });

  async function query(pk, prefix = '') {
    const items = [];
    let ExclusiveStartKey;
    do {
      const res = await doc.send(new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: prefix ? 'PK = :pk AND begins_with(SK, :p)' : 'PK = :pk',
        ExpressionAttributeValues: prefix ? { ':pk': pk, ':p': prefix } : { ':pk': pk },
        ExclusiveStartKey,
      }));
      items.push(...(res.Items ?? []));
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }

  async function batchWrite(requests) {
    for (let i = 0; i < requests.length; i += 25) {
      let batch = requests.slice(i, i + 25);
      for (let attempt = 0; batch.length && attempt < 5; attempt++) {
        const res = await doc.send(new BatchWriteCommand({ RequestItems: { [tableName]: batch } }));
        batch = res.UnprocessedItems?.[tableName] ?? [];
        if (batch.length) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
      }
      if (batch.length) throw new Error('Could not save everything; try again');
    }
  }

  return {
    async get(pk, sk) {
      const res = await doc.send(new GetCommand({ TableName: tableName, Key: { PK: pk, SK: sk } }));
      return res.Item ?? null;
    },
    async put(item) {
      await doc.send(new PutCommand({ TableName: tableName, Item: item }));
      return item;
    },
    async del(pk, sk) {
      await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: pk, SK: sk } }));
    },
    query,
    async batchGet(keys) {
      const out = [];
      for (let i = 0; i < keys.length; i += 100) {
        let req = { [tableName]: { Keys: keys.slice(i, i + 100).map(({ PK, SK }) => ({ PK, SK })) } };
        for (let attempt = 0; req && attempt < 5; attempt++) {
          const res = await doc.send(new BatchGetCommand({ RequestItems: req }));
          out.push(...(res.Responses?.[tableName] ?? []));
          req = Object.keys(res.UnprocessedKeys ?? {}).length ? res.UnprocessedKeys : null;
          if (req) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
        }
      }
      return out;
    },
    batchPut: (items) => batchWrite(items.map((Item) => ({ PutRequest: { Item } }))),
    batchDel: (keys) => batchWrite(keys.map(({ PK, SK }) => ({ DeleteRequest: { Key: { PK, SK } } }))),

    /**
     * Saves a buyer's reservation (which held `previousQty` before, 0 if new) and moves the item's
     * count by the difference, failing with SoldOutError if the count would go over `wanted`.
     */
    async saveReservation({ listId, itemId, reservation, previousQty = 0, wanted }) {
      const delta = reservation.qty - previousQty;
      if (reservation.qty > wanted && delta > 0) throw new SoldOutError();
      const pk = listPk(listId);
      const count = delta > 0
        ? {
          Update: {
            TableName: tableName,
            Key: { PK: pk, SK: `COUNT#${itemId}` },
            UpdateExpression: 'ADD taken :d',
            ConditionExpression: 'attribute_not_exists(taken) OR taken <= :max',
            ExpressionAttributeValues: { ':d': delta, ':max': wanted - delta },
          },
        }
        : { Update: { TableName: tableName, Key: { PK: pk, SK: `COUNT#${itemId}` }, UpdateExpression: 'ADD taken :d', ExpressionAttributeValues: { ':d': delta } } };
      const write = { Put: { TableName: tableName, Item: reservation, ...unchanged(previousQty) } };
      const items = delta ? [count, write] : [write];
      try {
        await doc.send(new TransactWriteCommand({ TransactItems: items }));
      } catch (e) {
        if (e.name !== 'TransactionCanceledException') throw e;
        const reasons = e.CancellationReasons ?? [];
        if (delta && reasons[0]?.Code === 'ConditionalCheckFailed') throw new SoldOutError();
        if (reasons[items.length - 1]?.Code === 'ConditionalCheckFailed') throw new ChangedError();
        throw e;
      }
    },

    /** Removes a buyer's reservation (holding `qty`) and gives the quantity back. */
    async dropReservation({ listId, itemId, sub, qty }) {
      const pk = listPk(listId);
      await doc.send(new TransactWriteCommand({
        TransactItems: [
          { Delete: { TableName: tableName, Key: { PK: pk, SK: `RES#${itemId}#${sub}` }, ...unchanged(qty) } },
          { Update: { TableName: tableName, Key: { PK: pk, SK: `COUNT#${itemId}` }, UpdateExpression: 'ADD taken :d', ExpressionAttributeValues: { ':d': -qty } } },
        ],
      })).catch((e) => {
        if (e.name === 'TransactionCanceledException') throw new ChangedError();
        throw e;
      });
    },
  };
}
