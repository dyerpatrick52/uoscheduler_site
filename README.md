# UOScheduler

Pick your uOttawa courses and see every timetable that actually works.

UOScheduler is a full-stack web app that collects uOttawa's public course data, builds every conflict-free combination of lectures, labs and tutorials, and shows the results on a weekly calendar.

![UOScheduler showing a week of colour-coded classes, with the chosen courses listed on the left](docs/screenshot.webp)

> **Status:** UOScheduler launched in 2026 and had 836 unique visitors. The public site is now offline to save on hosting costs, but you can [run it yourself](#run-it-with-docker) with Docker.

## Features

- **Timetable generation:** builds every valid combination of sections for the courses you choose.
- **Filters:** days off, earliest start, latest end, blocked times, specific sections, no back-to-back classes, and no three classes in a row.
- **Conflict explanations:** when nothing fits, it tells you which courses clash or which filter ruled everything out.
- **Sorting and stats:** sort by fewest days, smallest gap, earliest finish or latest start, with weekly hours and the longest gap shown for each timetable.
- **Sharing and export:** copy a link to your selection, download an `.ics` calendar file, or print to PDF.
- **Professor ratings:** shows Rate My Professors scores for instructors when they are available.
- **Light and dark themes**, with a layout that works on phones.

## How it works

```mermaid
flowchart LR
  A[uOttawa catalogue<br/>and class search] --> B[Scraper<br/>Playwright]
  B --> C[(PostgreSQL)]
  C --> D[API<br/>Express]
  D --> E[Front end<br/>React]
```

1. **Scraper** (`src/scraper`): reads subjects and courses from the uOttawa catalogue, then sections and meeting times from the public class search. Failed steps are retried, and each run is logged in the database with its counts and errors.
2. **API** (`src/api`): serves the course data and generates timetables.
3. **Front end** (`frontend`): handles course search, filters and the calendar. In production, nginx serves it and forwards `/api` requests to the API.

### Generating timetables

The generator in [`src/api/schedules.ts`](src/api/schedules.ts) works in four steps:

1. Group each course's sections by letter, so a lecture stays with its own labs and tutorials.
2. List the valid choices for each course: the lecture, plus one section of each other type it needs.
3. Add one course at a time, dropping any partial timetable as soon as two classes overlap. This avoids building combinations that could never work.
4. Apply the filters. If nothing is left, check the courses and filters to explain why.

## Tech stack

| Part | Built with |
|---|---|
| Front end | React 19, TypeScript, Vite, Tailwind CSS, FullCalendar |
| API | Node.js, Express 5, TypeScript |
| Database | PostgreSQL 16 |
| Scraper | Playwright, node-cron |
| Deployment | Docker Compose, nginx |

## Run it with Docker

You need [Git](https://git-scm.com/downloads) and [Docker](https://www.docker.com/products/docker-desktop).

```bash
git clone https://github.com/dyerpatrick52/uoscheduler_site.git
cd uoscheduler_site
cp .env.example .env        # then set POSTGRES_PASSWORD in .env
docker compose up --build -d
```

The app is now at <http://localhost>, but its database is empty. Fill it by running the scraper once:

```bash
docker compose run --rm scraper node -e "require('./dist/scraper').runScraper()"
```

A full run covers every subject and term, so it takes a while. For a smaller data set, limit the class search to certain terms and a few subjects:

```bash
docker compose run --rm -e TERM_FILTER=winter -e SUBJECT_LIMIT=5 scraper node -e "require('./dist/scraper').runScraper()"
```

While the containers are running, the scraper also runs by itself at 02:00 on April 1 and May 1. You can change this in `src/scheduler/index.ts`.

To stop everything, run `docker compose down`. Adding `-v` also deletes the database.

## Develop locally

You need Node.js 22 and Docker. In `.env`, keep `POSTGRES_HOST=localhost` and set `POSTGRES_PORT=5432` to match the Docker database.

```bash
docker compose up -d db                        # database

npm install
npm run dev:api                                # API on http://localhost:3000

cd frontend                                    # in a second terminal
npm install
npm run dev                                    # front end on http://localhost:5173
```

To run the scraper outside Docker, install its browser with `npx playwright install chromium`, then use one of these from the project root:

| Command | What it does |
|---|---|
| `npm run dev:scrape` | Full run: subjects, courses and sections |
| `npm run sections` | Sections only, using the subjects already in the database |

### Environment variables

| Variable | Purpose |
|---|---|
| `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Database connection. Docker Compose sets the host and port for its own containers. |
| `TERM_FILTER` | Only scrape sections for terms whose name contains this text. Separate several with commas. |
| `SUBJECT_LIMIT` | Only scrape sections for the first few subjects. |
| `HEADLESS`, `SLOW_MO` | Set `HEADLESS=false` to watch the browser, and `SLOW_MO` to slow it down. Local use only. |
| `RMP_SCHOOL_ID` | Rate My Professors school ID. Defaults to uOttawa. |

## API

These are the API's own paths. Through the front end, add `/api` in front.

| Method | Path | Returns |
|---|---|---|
| `GET` | `/health` | Service status |
| `GET` | `/terms` | All terms |
| `GET` | `/subjects` | All subjects |
| `GET` | `/subjects/:subjectCode/courses` | Courses in a subject |
| `GET` | `/terms/:termCode/subjects/:subjectCode/courses/:courseCode/sections` | Sections of a course in a term |
| `POST` | `/schedules/generate` | Valid timetables, or the reasons none exist |
| `GET` | `/rmp/rating?name=` | Rate My Professors rating for an instructor |
| `POST` | `/feedback` | Saves a feedback message |

Example body for `/schedules/generate`:

```json
{
  "term_code": "2261",
  "courses": ["CSI 2110", "MAT 1341"],
  "filters": {
    "free_days": ["Fr"],
    "earliest_start": "09:00",
    "no_three_in_row": true
  }
}
```

## Project structure

```
src/
  api/         Express API and timetable generator
  db/          Database connection and queries
  scheduler/   Scheduled scraper runs
  scraper/     Playwright scraper
frontend/      React app and nginx config
init/          Database schema, applied on first start
```

## Disclaimer

UOScheduler is an independent student project. It is not affiliated with or endorsed by the University of Ottawa. Always confirm your timetable in the university's own system before you enrol.

Built by [Patrick Dyer](https://portfolio.pdyer.ca).
