# School Calendar App

A planner for keeping track of school. It puts your classes, assignments, tests, projects and notes on one calendar so you can see what's due and where you need to be.

You set up your semester (when it starts, how many weeks, finals and breaks) and add your classes with their meeting times and rooms. It then fills in all of your class meetings for the whole semester and skips the breaks. After that you add your coursework and it all shows up on the calendar. Everything is saved to your account so it's the same on your laptop and your phone.

## Features

- Month, week, day and schedule views
- Classes with a color, meeting times and room numbers
- Assignments and tests with due dates, how much they're worth, study topics and a study checklist
- Projects with milestones that show up on the calendar
- Class notes
- Multiple semesters. It follows the current semester and switches when it ends, and you can still look at past or upcoming ones
- Breaks, so classes don't show up when there's no school
- A task board with a column for each class, showing what's coming up and what's already done
- Search through all your coursework
- Share your class schedule with friends by username, or add a friend's schedule yourself
- Show your Google Calendar events next to your coursework (read only)
- Accounts with a username and password
- An admin page to see accounts
- Light and dark mode, works on mobile, and has keyboard shortcuts
- Docker image that gets built and published by GitHub Actions

## Built with

- [Bun](https://bun.sh/)
- React 19 and TypeScript
- [TanStack Start](https://tanstack.com/start), Router and Query
- [Hono](https://hono.dev/) for the API
- [Better Auth](https://www.better-auth.com/) for accounts
- [Drizzle ORM](https://orm.drizzle.team/) with SQLite
- [Tailwind CSS](https://tailwindcss.com/)
- [Vite](https://vite.dev/)
- Google Calendar API
- Docker and GitHub Actions

## Screenshots

![Month view](docs/screenshots/month-view.png)

| Week view | Coursework details |
| --- | --- |
| ![Week view](docs/screenshots/week-view.png) | ![Coursework details](docs/screenshots/item-details.png) |

![Task board](docs/screenshots/task-board.png)

## Setup

You need [Bun](https://bun.sh/) 1.3.4 or newer.

Install the dependencies:
```bash
bun install
```

Copy the example env file:
```bash
cp .env.example .env
```

Then fill it in:

| Variable | Needed? | What it's for |
| --- | --- | --- |
| `DATABASE_URL` | No | Where the SQLite database goes. Defaults to `file:local.db` |
| `BETTER_AUTH_SECRET` | Yes | A long random string for signing sessions. You can make one with `openssl rand -base64 32` |
| `BETTER_AUTH_URL` | Yes | The URL the app runs on. Use `http://localhost:3001` for development |
| `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` | No | Only for the Google Calendar part (see below) |
| `GOOGLE_REDIRECT_URI` | No | Only if the callback URL is different from `BETTER_AUTH_URL` + `/api/google-calendar/callback` |

`.env` and `local.db` are in `.gitignore` so they don't get committed.

### Database

You don't have to set up the database. It uses a SQLite file, and the first time the API gets a request it creates the file and runs the migrations in [`drizzle/`](drizzle/) by itself.

If you change [`src/db/schema.ts`](src/db/schema.ts), make a new migration with:
```bash
bunx drizzle-kit generate
```

### Running it

```bash
bun run dev
```

Then go to <http://localhost:3001> and make an account.

For production:
```bash
bun run build
bun run start
```

This runs on port 3000 unless you set `PORT`.

### Docker

Set `BETTER_AUTH_SECRET` in `.env` first, then:
```bash
docker compose up -d
```

The database is kept in a Docker volume, so rebuilding doesn't delete anything. It runs on port 3000, or set `HOST_PORT` to change it.

### Google Calendar (optional)

1. In the [Google Cloud Console](https://console.cloud.google.com/), turn on the Google Calendar API.
2. Make an OAuth client ID for a web application.
3. Add `http://localhost:3001/api/google-calendar/callback` as a redirect URI (or your real URL if it's deployed).
4. Put the client ID and secret in `.env`.

It only asks for read access to your calendars.

## Testing

There aren't any automated tests. Before committing run:
```bash
bun run check
```

This type checks everything and makes sure it builds. To make sure the server and database are working, start the app and go to <http://localhost:3001/api/health>. It should return `{"ok":true,...}`.
