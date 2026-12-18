import { DatabaseSync } from "node:sqlite";
import { Bot, InlineKeyboard } from "grammy";

const SERVICES = {
  cut: { name: "Haircut", price: "$25" },
  beard: { name: "Beard trim", price: "$15" },
  combo: { name: "Haircut + beard", price: "$35" },
};
const HOURS = ["10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00"];
const CLOSED_WEEKDAY = 0; // Sunday
const DAYS_AHEAD = 7;
const MAX_PER_CLIENT = 3; // stops one person from filling the whole calendar

export function openDb(path) {
  const db = new DatabaseSync(path);
  // shortcut: one specialist, so a slot is unique by day and time. Add a staff column for more.
  db.exec(`CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    client TEXT NOT NULL,
    service TEXT NOT NULL,
    day TEXT NOT NULL,
    time TEXT NOT NULL,
    UNIQUE (day, time)
  )`);
  return db;
}

export function createBot(token, { db, adminId, timeZone = "UTC", now = () => new Date(), botInfo }) {
  const bot = new Bot(token, { botInfo });
  const chat = bot.chatType("private");

  // "2026-12-18 14:05" in the shop's time zone; compares correctly as text.
  const localNow = () => now().toLocaleString("sv-SE", { timeZone }).slice(0, 16);
  localNow(); // a wrong time zone must stop the bot now, not break every booking later

  const openDays = () => {
    const today = Date.parse(localNow().slice(0, 10));
    return Array.from({ length: DAYS_AHEAD }, (_, i) => new Date(today + i * 86_400_000))
      .filter((d) => d.getUTCDay() !== CLOSED_WEEKDAY)
      .map((d) => d.toISOString().slice(0, 10));
  };
  const freeTimes = (day) => {
    if (!openDays().includes(day)) return [];
    const taken = db.prepare("SELECT time FROM bookings WHERE day = ?").all(day).map((b) => b.time);
    return HOURS.filter((time) => !taken.includes(time) && `${day} ${time}` > localNow());
  };
  const upcoming = (userId) =>
    db.prepare(`SELECT * FROM bookings WHERE day || ' ' || time > ? AND (? IS NULL OR user_id = ?) ORDER BY day, time`)
      .all(localNow(), userId, userId);

  const dayLabel = (day) =>
    new Date(day).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const describe = (b) => `${SERVICES[b.service]?.name ?? b.service}, ${dayLabel(b.day)} at ${b.time}`;

  const notifyAdmin = async (text) => {
    if (!adminId) return;
    // Never throws: a failed notification must not hide the booking from the client.
    // Call it before updating the client's message, which can fail.
    await bot.api.sendMessage(adminId, text).catch((e) => console.error("Admin notification failed:", e.message));
  };

  const serviceMenu = () => {
    const kb = new InlineKeyboard();
    for (const [id, s] of Object.entries(SERVICES)) kb.text(`${s.name}, ${s.price}`, `service:${id}`).row();
    return kb;
  };
  const dayMenu = (service, days) => {
    const kb = new InlineKeyboard();
    days.forEach((d, i) => {
      kb.text(dayLabel(d), `day:${service}:${d}`);
      if (i % 2) kb.row();
    });
    return kb.row().text("« Back", "menu");
  };
  const timeMenu = (service, day) => {
    const kb = new InlineKeyboard();
    freeTimes(day).forEach((t, i) => {
      kb.text(t, `time:${service}:${day}:${t}`);
      if (i % 3 === 2) kb.row();
    });
    return kb.row().text("« Back", `service:${service}`);
  };

  chat.command("start", (ctx) =>
    ctx.reply("Welcome to Northside Barbers (demo)!\n\nChoose a service to book. Your bookings: /my", {
      reply_markup: serviceMenu(),
    }));
  chat.command("book", (ctx) => ctx.reply("Choose a service:", { reply_markup: serviceMenu() }));
  chat.command("id", (ctx) => ctx.reply(`Your Telegram ID: ${ctx.from.id}`));

  chat.command("my", (ctx) => {
    const mine = upcoming(ctx.from.id);
    if (!mine.length) return ctx.reply("You have no upcoming bookings. Book one: /book");
    const kb = new InlineKeyboard();
    for (const b of mine) kb.text(`Cancel ${dayLabel(b.day)}, ${b.time}`, `cancel:${b.id}`).row();
    return ctx.reply(`Your bookings:\n\n${mine.map((b) => `• ${describe(b)}`).join("\n")}`, { reply_markup: kb });
  });

  chat.command("bookings").filter((ctx) => ctx.from.id === adminId, (ctx) => {
    const all = upcoming(null);
    return ctx.reply(all.length ? all.map((b) => `• ${describe(b)}: ${b.client}`).join("\n") : "No upcoming bookings.");
  });

  // Answer first so the button never keeps spinning. Telegram rejects late answers; the tap itself still counts.
  chat.on("callback_query:data", async (ctx, next) => {
    await ctx.answerCallbackQuery().catch(() => {});
    await next();
  });

  chat.callbackQuery("menu", (ctx) => ctx.editMessageText("Choose a service:", { reply_markup: serviceMenu() }));

  // Old messages keep their buttons, so every step checks that its choice is still valid.
  chat.callbackQuery(/^service:(\w+)$/, (ctx) => {
    const service = ctx.match[1];
    if (!SERVICES[service]) return ctx.editMessageText("Choose a service:", { reply_markup: serviceMenu() });
    const days = openDays().filter((d) => freeTimes(d).length);
    const prompt = days.length ? "Choose a day:" : `No free times in the next ${DAYS_AHEAD} days.`;
    return ctx.editMessageText(`${SERVICES[service].name}. ${prompt}`, { reply_markup: dayMenu(service, days) });
  });

  chat.callbackQuery(/^day:(\w+):([\d-]+)$/, (ctx) => {
    const [, service, day] = ctx.match;
    if (!SERVICES[service] || !freeTimes(day).length)
      return ctx.editMessageText("That day is no longer available. Choose a service:", { reply_markup: serviceMenu() });
    return ctx.editMessageText(`${SERVICES[service].name}, ${dayLabel(day)}. Choose a time:`, {
      reply_markup: timeMenu(service, day),
    });
  });

  chat.callbackQuery(/^time:(\w+):([\d-]+):([\d:]+)$/, (ctx) => {
    const [, service, day, time] = ctx.match;
    if (!SERVICES[service] || !freeTimes(day).includes(time))
      return ctx.editMessageText("That time is no longer available. Choose a service:", { reply_markup: serviceMenu() });
    return ctx.editMessageText(`${describe({ service, day, time })}, ${SERVICES[service].price}.\n\nConfirm?`, {
      reply_markup: new InlineKeyboard()
        .text("Confirm", `confirm:${service}:${day}:${time}`).row()
        .text("« Back", `day:${service}:${day}`),
    });
  });

  chat.callbackQuery(/^confirm:(\w+):([\d-]+):([\d:]+)$/, async (ctx) => {
    const [, service, day, time] = ctx.match;
    const booking = { service, day, time };
    const done = (b) => `Booked: ${describe(b)}.\n\nSee or cancel: /my`;

    // A double tap on Confirm must not tell the client their own slot is taken.
    const mine = upcoming(ctx.from.id);
    const existing = mine.find((b) => b.day === day && b.time === time);
    if (existing) return ctx.editMessageText(done(existing));
    if (mine.length >= MAX_PER_CLIENT)
      return ctx.editMessageText(`You already have ${MAX_PER_CLIENT} bookings. Cancel one first: /my`);
    if (!SERVICES[service] || !freeTimes(day).includes(time))
      return ctx.editMessageText("Sorry, that time was just taken. Choose a service:", { reply_markup: serviceMenu() });

    const { first_name, username } = ctx.from;
    const client = username ? `${first_name} (@${username})` : first_name;
    db.prepare("INSERT INTO bookings (user_id, client, service, day, time) VALUES (?, ?, ?, ?, ?)")
      .run(ctx.from.id, client, service, day, time);
    await notifyAdmin(`New booking: ${describe(booking)}\nClient: ${client}`);
    await ctx.editMessageText(done(booking));
  });

  chat.callbackQuery(/^cancel:(\d+)$/, async (ctx) => {
    const booking = upcoming(ctx.from.id).find((b) => b.id === Number(ctx.match[1]));
    if (!booking) return ctx.editMessageText("This booking was already cancelled or has passed. /my");
    db.prepare("DELETE FROM bookings WHERE id = ?").run(booking.id);
    await notifyAdmin(`Cancelled: ${describe(booking)}\nClient: ${booking.client}`);
    await ctx.editMessageText(`Cancelled: ${describe(booking)}.\n\nBook again: /book`);
  });

  chat.on("message", (ctx) => ctx.reply("Book a visit: /book\nYour bookings: /my"));

  bot.catch(({ error }) => console.error("Update failed:", error.message));
  return bot;
}

if (import.meta.main) {
  const { BOT_TOKEN, ADMIN_ID, TIME_ZONE } = process.env;
  if (!BOT_TOKEN) {
    console.error("BOT_TOKEN is empty. Copy .env.example to .env and paste the token from @BotFather.");
    process.exit(1);
  }
  const bot = createBot(BOT_TOKEN, {
    db: openDb("bookings.db"),
    adminId: Number(ADMIN_ID) || undefined,
    timeZone: TIME_ZONE || "UTC",
  });
  await bot.api.setMyCommands([
    { command: "book", description: "Book a visit" },
    { command: "my", description: "Your bookings" },
  ]);
  await bot.start({ onStart: (me) => console.log(`Running: https://t.me/${me.username}`) });
}
