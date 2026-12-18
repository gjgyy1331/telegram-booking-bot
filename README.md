# Telegram Booking Bot

Telegram bot that lets clients book a visit in four taps. The demo business is a fictional barbershop.

![Booking flow: service, day, time, confirmation and the owner's notification](screenshots/1-flow.png)

![The live bot in Telegram Desktop](screenshots/2-telegram.png)

## Features

- Service, day and time chosen with inline buttons, then a confirmation step
- Only free, future slots are offered, and a slot cannot be booked twice
- `/my` shows the client's bookings and cancels them
- The owner gets a message about every booking and cancellation, and sees the full list with `/bookings`
- Bookings are stored in SQLite and survive a restart

## Run

Needs Node.js 24.2 or newer.

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Copy `.env.example` to `.env`, paste the token and set `TIME_ZONE` to the business's time zone, for example `Europe/London`. Otherwise past times may be offered.
3. Run:

```
npm install
npm start
```

4. Send `/id` to the bot, put the number in `ADMIN_ID` and restart to get owner notifications.

Services, prices and opening hours are at the top of `bot.js`.

## Tests

`npm test` runs the booking flow without a network connection.

## Tech

JavaScript (Node.js), [grammY](https://grammy.dev), SQLite.

## About

Self-initiated demo, not a client project. The business is fictional.
