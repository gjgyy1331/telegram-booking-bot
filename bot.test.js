import assert from "node:assert/strict";
import { test } from "node:test";
import { createBot, openDb } from "./bot.js";

const ADMIN = 99;

// Thursday 17 December 2026, 14:30 UTC. No network: API calls are recorded instead of sent.
// `fail(method, payload)` returning true makes that API call fail.
function setup({ fail = () => false, timeZone } = {}) {
  const calls = [];
  let id = 0;
  const clock = { now: new Date("2026-12-17T14:30:00Z") };
  const db = openDb(":memory:");
  const bot = createBot("1:test", {
    db, adminId: ADMIN, timeZone, now: () => clock.now,
    botInfo: { id: 1, is_bot: true, first_name: "Bot", username: "test_bot" },
  });
  bot.api.config.use(async (_prev, method, payload) => {
    if (fail(method, payload)) return { ok: false, error_code: 400, description: "test failure" };
    calls.push({ method, ...payload });
    return { ok: true, result: true };
  });
  const user = (uid) => ({ id: uid, is_bot: false, first_name: `User${uid}` });
  const chat = (uid) => ({ id: uid, type: "private", first_name: `User${uid}` });
  const last = (uid) => calls.filter((c) => c.chat_id === uid).at(-1);
  return {
    db, clock, last,
    send: async (uid, text) => {
      const entities = text.startsWith("/") ? [{ type: "bot_command", offset: 0, length: text.length }] : undefined;
      await bot.handleUpdate({ update_id: ++id, message: { message_id: id, date: 0, chat: chat(uid), from: user(uid), text, entities } });
      return last(uid);
    },
    tap: async (uid, data) => {
      await bot.handleUpdate({ update_id: ++id, callback_query: { id: String(id), from: user(uid), chat_instance: "1", data, message: { message_id: 1, date: 0, chat: chat(uid) } } });
      return last(uid);
    },
  };
}
const buttons = (msg) => msg.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
const count = (db) => db.prepare("SELECT count(*) AS n FROM bookings").get().n;

test("a client can go from /start to a confirmed booking using only the buttons shown", async () => {
  const t = setup();
  let msg = await t.send(5, "/start");
  for (const step of ["service:cut", "day:cut:2026-12-18", "time:cut:2026-12-18:10:00", "confirm:cut:2026-12-18:10:00"]) {
    assert.ok(buttons(msg).includes(step), `${step} is offered`);
    msg = await t.tap(5, step);
  }
  assert.match(msg.text, /Booked: Haircut, Fri, Dec 18 at 10:00/);
  assert.match(t.last(ADMIN).text, /New booking.*\n.*User5/);
});

test("past times and Sundays are not offered", async () => {
  const t = setup();
  const days = buttons(await t.tap(5, "service:cut"));
  assert.ok(!days.includes("day:cut:2026-12-20"));
  const times = buttons(await t.tap(5, "day:cut:2026-12-17"));
  assert.ok(!times.includes("time:cut:2026-12-17:14:00"));
  assert.ok(times.includes("time:cut:2026-12-17:15:00"));
});

test("a slot cannot be booked twice, and a double tap stays confirmed", async () => {
  const t = setup();
  const slot = "confirm:cut:2026-12-18:10:00";
  await t.tap(5, slot);
  assert.match((await t.tap(5, slot)).text, /Booked/);
  assert.match((await t.tap(6, slot)).text, /just taken/);
  assert.equal(count(t.db), 1);
});

test("stale or invalid buttons never create a booking", async () => {
  const t = setup();
  for (const slot of ["cut:2026-12-17:10:00", "cut:2026-12-20:10:00", "cut:2027-06-01:10:00", "cut:2026-12-18:03:00", "nope:2026-12-18:10:00"])
    await t.tap(5, `confirm:${slot}`);
  assert.equal(count(t.db), 0);
});

test("one client can hold at most three bookings", async () => {
  const t = setup();
  for (const h of [10, 11, 12, 13]) await t.tap(5, `confirm:cut:2026-12-18:${h}:00`);
  assert.equal(count(t.db), 3);
});

test("only the owner can cancel, and the slot becomes free again", async () => {
  const t = setup();
  await t.tap(5, "confirm:cut:2026-12-18:10:00");
  const [cancel] = buttons(await t.send(5, "/my"));
  await t.tap(6, cancel);
  assert.equal(count(t.db), 1);
  await t.tap(5, cancel);
  assert.equal(count(t.db), 0);
  assert.match((await t.tap(6, "confirm:cut:2026-12-18:10:00")).text, /Booked/);
});

test("only the admin sees the full list", async () => {
  const t = setup();
  await t.tap(5, "confirm:cut:2026-12-18:10:00");
  assert.match((await t.send(ADMIN, "/bookings")).text, /User5/);
  assert.doesNotMatch((await t.send(6, "/bookings")).text, /User5/);
});

test("a failed admin notification does not lose the booking", async () => {
  const t = setup({ fail: (_method, payload) => payload.chat_id === ADMIN });
  assert.match((await t.tap(5, "confirm:cut:2026-12-18:10:00")).text, /Booked/);
  assert.equal(count(t.db), 1);
});

test("a tap still works when Telegram says the query is too old", async () => {
  const t = setup({ fail: (method) => method === "answerCallbackQuery" });
  assert.match((await t.tap(5, "confirm:cut:2026-12-18:10:00")).text, /Booked/);
  assert.equal(count(t.db), 1);
});

test("the admin is told about bookings and cancellations even if the client's message cannot be updated", async () => {
  const t = setup({ fail: (method) => method === "editMessageText" });
  // bot.catch handles errors only while polling, so here the failed edit reaches the test.
  await assert.rejects(t.tap(5, "confirm:cut:2026-12-18:10:00"));
  assert.match(t.last(ADMIN).text, /New booking/);
  const [cancel] = buttons(await t.send(5, "/my"));
  await assert.rejects(t.tap(5, cancel));
  assert.match(t.last(ADMIN).text, /Cancelled/);
});

test("confirming another service for an already booked slot shows the real booking", async () => {
  const t = setup();
  await t.tap(5, "confirm:cut:2026-12-18:10:00");
  assert.match((await t.tap(5, "confirm:combo:2026-12-18:10:00")).text, /Booked: Haircut, /);
});

test("a wrong time zone stops the bot at startup", () => {
  assert.throws(() => setup({ timeZone: "London" }), /time zone/);
});

test("a full week is explained instead of showing an empty day list", async () => {
  const t = setup();
  const insert = t.db.prepare("INSERT INTO bookings (user_id, client, service, day, time) VALUES (1, 'X', 'cut', ?, ?)");
  for (const day of [17, 18, 19, 21, 22, 23])
    for (let h = 10; h <= 18; h++) insert.run(`2026-12-${day}`, `${h}:00`);
  assert.match((await t.tap(5, "service:cut")).text, /No free times/);
});
