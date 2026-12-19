import { DatabaseSync } from 'node:sqlite';
import { randomInt, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { APP_ID, SKU, CRESTS, remaining } from '../f2p/catalog.mjs';

export class Rejected extends Error {}
function requireThat(value, code = 'invalid') {
  if (!value) throw new Rejected(code);
}

// VK Play wire format. Values are already URL-decoded, including the original JSON.
// Never stringify merchant_param again before checking its signature.
function verified(params, secret) {
  const keys = [...params.keys()];
  requireThat(secret && new Set(keys).size === keys.length && keys.length <= 40, 'signature');
  const sign = params.get('sign');
  requireThat(/^[a-f0-9]{32}$/i.test(sign || ''), 'signature');
  const raw = keys
    .filter((k) => k !== 'sign')
    .sort()
    .map((k) => k + '=' + params.get(k))
    .join('');
  const digest = createHash('md5')
    .update(raw + secret, 'utf8')
    .digest();
  requireThat(timingSafeEqual(digest, Buffer.from(sign, 'hex')), 'signature');
}
export function identify(query, secret) {
  requireThat(typeof query === 'string' && query.length < 4096, 'login');
  const q = new URLSearchParams(query);
  verified(q, secret);
  requireThat(q.get('appid') === APP_ID && /^[1-9]\d{0,19}$/.test(q.get('uid') || ''), 'login');
  return { uid: q.get('uid'), currency: q.get('currency') };
}
function minor(value) {
  const parts = /^(\d{1,7})(?:\.(\d{1,2})0*)?$/.exec(String(value));
  requireThat(parts, 'price');
  return Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
}

export function ledger(file, { price = 49, random = randomInt, now = Date.now } = {}) {
  requireThat(Number.isSafeInteger(price) && price > 0 && price < 1000000, 'price');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3500;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS players(uid TEXT PRIMARY KEY, equipped TEXT);
    CREATE TABLE IF NOT EXISTS orders(
      id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES players(uid),
      rub INTEGER NOT NULL, created INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','cancelled','ready','opened')),
      tid TEXT UNIQUE, crest TEXT, paid_at INTEGER, opened_at INTEGER, UNIQUE(uid,crest)
    );
    CREATE TABLE IF NOT EXISTS review(
      tid TEXT PRIMARY KEY, ref TEXT NOT NULL, uid TEXT NOT NULL, rub INTEGER NOT NULL,
      reason TEXT NOT NULL, received_at INTEGER NOT NULL, resolved_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_free ON orders(uid) WHERE rub=0;
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON orders(uid) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS account ON orders(uid,created);
  `);
  const query = (sql) => db.prepare(sql);
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function ensure(uid) {
    if (query('INSERT OR IGNORE INTO players(uid) VALUES(?)').run(uid).changes) {
      query("INSERT INTO orders(id,uid,rub,created,state) VALUES(?,?,0,?,'ready')").run(
        randomUUID(),
        uid,
        now(),
      );
    }
  }
  function read(uid) {
    const rows = query('SELECT * FROM orders WHERE uid=? ORDER BY created,rowid').all(uid);
    const owned = rows.filter((o) => o.crest).map((o) => o.crest);
    const ready = rows.find((o) => o.state === 'ready');
    const pending = rows.find((o) => o.state === 'pending');
    const { equipped } = query('SELECT equipped FROM players WHERE uid=?').get(uid);
    const review = query('SELECT ref FROM review WHERE uid=? AND resolved_at IS NULL LIMIT 1').get(uid);
    return {
      owned,
      equipped,
      price,
      review: review?.ref || null,
      ready: ready ? { id: ready.id, free: ready.rub === 0 } : null,
      pending: pending ? { id: pending.id, rub: pending.rub, created: pending.created } : null,
      history: rows
        .filter((o) => o.state === 'opened')
        .map((o) => ({ id: o.id, at: o.opened_at, rub: o.rub, crest: o.crest })),
    };
  }
  function account(uid, action = 'state', input = {}) {
    return atomic(() => {
      ensure(uid);
      const state = read(uid);
      const out = {};
      switch (action) {
        case 'state':
          break;
        case 'order': {
          requireThat(input.price === price && input.sku === SKU, 'price');
          requireThat(!state.review, 'review');
          requireThat(!state.ready && !state.pending && remaining(state.owned).length > 0, 'refresh');
          const id = randomUUID();
          query("INSERT INTO orders(id,uid,rub,created,state) VALUES(?,?,?,?,'pending')").run(
            id,
            uid,
            price,
            now(),
          );
          out.merchant = {
            amount: price,
            currency: 'RUB',
            item_id: SKU,
            additional_param: id,
            description: 'Ларец Кносса · 1 случайный герб',
          };
          break;
        }
        case 'cancel': {
          requireThat(state.pending && input.id === state.pending.id, 'refresh');
          query("UPDATE orders SET state='cancelled' WHERE id=? AND uid=?").run(input.id, uid);
          break;
        }
        case 'open': {
          const order = query('SELECT * FROM orders WHERE uid=? AND id=?').get(uid, input.id || '');
          requireThat(order && ['ready', 'opened'].includes(order.state), 'refresh');
          if (order.crest) {
            out.reveal = order.crest;
            break;
          }
          const pool = remaining(state.owned);
          requireThat(pool.length > 0, 'full');
          const id = pool[random(pool.length)].id;
          query("UPDATE orders SET state='opened',crest=?,opened_at=? WHERE id=?").run(
            id,
            now(),
            order.id,
          );
          out.reveal = id;
          break;
        }
        case 'equip':
          requireThat(input.id === null || state.owned.includes(input.id), 'ownership');
          query('UPDATE players SET equipped=? WHERE uid=?').run(input.id, uid);
          break;
        default:
          throw new Rejected('action');
      }
      return { ...read(uid), ...out };
    });
  }

  // This method is not exposed as an HTTP endpoint. Only verified receipts or
  // the loopback-only demo may settle an order. Closing the frame grants nothing.
  function settle(uid, tid, sum, m) {
    requireThat(typeof uid === 'string' && /^[1-9]\d{0,19}$/.test(uid), 'uid');
    requireThat(/^[a-zA-Z0-9_-]{1,128}$/.test(tid || ''), 'tid');
    requireThat(
      m &&
        typeof m.additional_param === 'string' &&
        m.item_id === SKU &&
        m.currency === 'RUB' &&
        (m.uid === undefined || String(m.uid) === uid),
      'product',
    );
    return atomic(() => {
      const order = query('SELECT * FROM orders WHERE uid=? AND id=? AND rub>0').get(
        uid,
        m.additional_param,
      );
      requireThat(
        order && minor(sum) === order.rub * 100 && minor(m.amount) === order.rub * 100,
        'price',
      );
      if (order.tid === tid) return { status: 'ok' };
      requireThat(!query('SELECT id FROM orders WHERE tid=?').get(tid), 'duplicate');
      const issue = query('SELECT ref FROM review WHERE tid=?').get(tid);
      if (issue) {
        requireThat(issue.ref === order.id, 'duplicate');
        return { status: 'error', errcode: 1, errmsg: 'review' };
      }
      // A late receipt can still deliver a closed order. Do not silently lose a
      // second payment if the player already filled the collection.
      const count = query(
        "SELECT COUNT(*) AS n FROM orders WHERE uid=? AND state IN ('opened','ready')",
      ).get(uid).n;
      if (order.tid || count >= CRESTS.length) {
        const reason = order.tid ? 'second_charge' : 'collection_full';
        query('INSERT INTO review(tid,ref,uid,rub,reason,received_at) VALUES(?,?,?,?,?,?)').run(
          tid,
          order.id,
          uid,
          order.rub,
          reason,
          now(),
        );
        return { status: 'error', errcode: 1, errmsg: 'review' };
      }
      query("UPDATE orders SET state='ready',tid=?,paid_at=? WHERE id=?").run(tid, now(), order.id);
      return { status: 'ok' };
    });
  }
  function callback(q, secret) {
    verified(q, secret);
    requireThat(!q.has('appid') || q.get('appid') === APP_ID, 'appid');
    let m;
    try {
      m = JSON.parse(q.get('merchant_param'));
    } catch {
      throw new Rejected('product');
    }
    return settle(q.get('uid'), q.get('tid'), q.get('sum'), m);
  }
  function demo(uid, id) {
    const o = query("SELECT * FROM orders WHERE id=? AND uid=? AND rub>0 AND state='pending'").get(
      id || '',
      uid,
    );
    requireThat(o, 'refresh');
    settle(uid, 'demo-' + o.id, o.rub, {
      item_id: SKU,
      additional_param: o.id,
      amount: o.rub,
      currency: 'RUB',
    });
    return account(uid);
  }
  return { account, callback, demo, close: () => db.close() };
}
