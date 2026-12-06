# Portfolio Tracker: Windows Install Guide

Portfolio Tracker runs entirely on your own Windows PC: your holdings stay on your computer,
and the app has no login because only your PC can reach it. Plan on about an hour the first
time, mostly waiting for downloads.

The app has three parts that run together:

| Part | What it does | Where it runs |
| --- | --- | --- |
| Database (MySQL) | Stores your portfolios and price history | Inside Docker Desktop |
| Server | Fetches prices from Yahoo Finance and does the calculations | A Command Prompt window |
| Web page | What you look at and click | Your browser, at http://localhost:5173 |

You need Windows 10 or 11 (64-bit), about 10 GB of free disk space, and an internet
connection. Every command in this guide is typed into **Command Prompt** (press the Windows
key, type `cmd`, press Enter). Copy each command exactly, press Enter, and wait for it to
finish before typing the next one.

## Step 1: Install Git, Node.js and Docker Desktop

Install these three free programs once. Accept the default options in each installer.

1. **Git** downloads the app's code. Get it from [git-scm.com/download/win](https://git-scm.com/download/win) and run the installer.
2. **Node.js** runs the server and the web page. Go to [nodejs.org](https://nodejs.org), download the **LTS** version, and run the installer.
3. **Docker Desktop** runs the database. Download it from [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/) (free for personal use). Keep **Use WSL 2** ticked during the install, and restart the PC if asked.
4. Open **Docker Desktop** from the Start menu. Accept its terms; you can skip signing in. Wait until the bottom-left corner says **Engine running**.
5. Open a **new** Command Prompt and check each program answers with a version number:

```
git --version
node --version
docker --version
```

`node --version` should show **v22** or higher. If a command says it is "not recognized",
close Command Prompt, open a new one, and try again; if it still fails, restart the PC.

## Step 2: Download the app

This copies the app into a `portfolio-tracker` folder inside your Documents folder. In
Command Prompt:

```
cd %USERPROFILE%\Documents
git clone https://github.com/gopuma/portfolio-tracker.git
cd portfolio-tracker
```

The app lives at `Documents\portfolio-tracker` from now on. Every later step starts from
this folder: if you open a new Command Prompt, go back to it with
`cd %USERPROFILE%\Documents\portfolio-tracker`.

## Step 3: Create the settings file

The app will not start without a settings file called `.env` that holds your database
passwords. Make it from the example that comes with the app:

```
copy .env.example .env
notepad .env
```

Notepad opens the file. Change only these two lines:

```
DB_PASSWORD=REPLACE_WITH_A_STRONG_PASSWORD
DB_ROOT_PASSWORD=REPLACE_WITH_A_STRONG_ROOT_PASSWORD
```

Replace each placeholder with a password you make up: two **different** passwords, at least
16 characters, using **only letters and numbers** (no spaces or symbols). For example
`DB_PASSWORD=tiger7Lamp42river9Q`. Save (Ctrl+S) and close Notepad.

You never type these passwords into the app; it reads them from this file. Keep the file
private, and do not delete it, because the database is locked with these passwords.

## Step 4: Start the database

Make sure Docker Desktop is open and says **Engine running**, then:

```
docker compose up -d mysql
```

The first time, this downloads MySQL (a few hundred MB), so give it a few minutes. Then
check it is ready:

```
docker compose ps
```

Wait until the STATUS column shows **(healthy)**; this usually takes under a minute. Run the
command again to refresh. The database now starts by itself whenever Docker Desktop is
running, and it keeps your data when you shut down the PC.

## Step 5: Set up and start the app

First set up the server and load market data. This is done once; the downloads take about
10 to 20 minutes in total.

```
cd backend
npm install
npm run migrate
npm run seed
npm run backfill
npm run history:load
```

What each line does:

1. `npm install` downloads the server's building blocks. Yellow "warn" lines are normal.
2. `npm run migrate` creates the tables in the database.
3. `npm run seed` adds the markets the app watches (indices, exchange rates, gold).
4. `npm run backfill` downloads their price history from Yahoo Finance. It pauses between requests on purpose.
5. `npm run history:load` downloads long history back to 1985, which the Stress Test and Strategy Lab pages need.

Now start the server. Leave this window open: closing it stops the app.

```
npm run dev
```

Open a **second** Command Prompt for the web page, and leave it open too:

```
cd %USERPROFILE%\Documents\portfolio-tracker\frontend
npm install
npm run dev
```

Open **http://localhost:5173** in your browser. The Overview page with market cards means
everything works.

**Optional, for the Predictions page:** its leaderboard starts empty. To fill it, run
`docker compose up -d ml-sidecar` from the `portfolio-tracker` folder (the first build takes
several minutes), then `npm run backtest` from the `backend` folder in a third Command Prompt.

## Step 6: Record your own portfolio

The app starts with no portfolios; everything you enter stays on your PC. For Korean, click
**한국어** at the top right.

1. Click **Portfolios** in the top menu, then **+ New portfolio**. Type a name (for example "Main account") and click **Create**.
2. Click the new portfolio's name to open it.
3. In **Register a Ticker**, search by name or symbol, for example `Apple`, `TSLA`, `Samsung` or `005930`. US and Korean stocks and ETFs are found. Click the right result.
4. Fill in **Volume (shares)** and **Price paid (per share)**. Use the share count and **average cost** your broker's app shows. Leave the price blank to use the latest close.
5. Optionally type an **Account** name (for example the broker, or ISA), so you can tell accounts apart. Click **Add holding**.
6. Repeat for each stock. Adding a stock you already hold adds to it and works out the new average cost (or type the broker's figure in **Avg cost after buy**).
7. For cash, use **Add Cash**: pick the currency, type the amount, and click **Add cash**.

To fix a mistake, double-click the shares, cost or account in the **Holdings** table and
type the correct value, or click **Remove**, tick the rows to delete, and click
**Remove selected**. A portfolio holds up to 30 stocks; make a second portfolio for more.

After adding your stocks, run `npm run history:load` once more from the `backend` folder (in
a new Command Prompt, the app can keep running). This loads their long history so the
**Stress Test** can replay past crashes on your portfolio.

## Everyday use

### Starting the app

1. Open **Docker Desktop** and wait for **Engine running**. The database starts by itself.
2. In one Command Prompt: `cd %USERPROFILE%\Documents\portfolio-tracker\backend`, then `npm run dev`.
3. In a second Command Prompt: `cd %USERPROFILE%\Documents\portfolio-tracker\frontend`, then `npm run dev`.
4. Open **http://localhost:5173**.

Prices update by themselves at 06:30 Korea time, Tuesday to Saturday, while the server
window is open. If the PC was off at that time, the app catches up within a few minutes of
starting.

### Stopping the app

In each Command Prompt window press **Ctrl+C**, type `Y` if asked "Terminate batch job", and
close the window. You can quit Docker Desktop too; your data is kept.

### Getting updates

When the app gets new features on GitHub, stop the app, then run:

```
cd %USERPROFILE%\Documents\portfolio-tracker
git pull
cd backend
npm install
npm run migrate
cd ..\frontend
npm install
```

Then start the app as usual. Your portfolios are not touched by updates.

### Backing up your data

With Docker Desktop running, this saves everything to a file called `portfolio-backup.sql`
in the `portfolio-tracker` folder:

```
cd %USERPROFILE%\Documents\portfolio-tracker
docker exec -i portfolio-mysql sh -c "exec mysqldump -uroot -p$MYSQL_ROOT_PASSWORD --databases portfolio" > portfolio-backup.sql
```

To restore that file later:

```
docker exec -i portfolio-mysql sh -c "exec mysql -uroot -p$MYSQL_ROOT_PASSWORD" < portfolio-backup.sql
```

Never run `docker compose down -v`: the `-v` deletes the database and everything in it.

## Troubleshooting

Most problems come from Docker Desktop not running or the `.env` file being missing. Find the
message you see:

| What you see | What to do |
| --- | --- |
| `docker` says "error during connect" or "cannot find the file specified" | Docker Desktop is not running. Open it, wait for **Engine running**, and run the command again. |
| Docker Desktop says WSL needs updating, or will not start | Right-click Command Prompt, choose **Run as administrator**, run `wsl --update`, then restart the PC. If it mentions virtualization, turn on "Virtualization" (VT-x or SVM) in the PC's BIOS settings. |
| "DB_ROOT_PASSWORD is required" or "Missing required env var(s)" | The settings file is missing. Redo Step 3 in the `portfolio-tracker` folder. The file must be called exactly `.env`, not `.env.txt`: `dir /a .env` should list it. |
| "Access denied for user 'portfolio'" | The passwords in `.env` were changed after the database was first created. Put the original passwords back. If you have not entered any data yet, you can start over with `docker compose down -v` and Step 4 (this deletes the database). |
| "ECONNREFUSED 127.0.0.1:3306" | The database is not running. Open Docker Desktop and check `docker compose ps` shows **(healthy)**. |
| "ports are not available" or "address already in use" for 3306 | Another MySQL is installed on the PC. Change `DB_PORT=3306` to `DB_PORT=3307` in `.env` and redo Step 4. |
| "'npm' is not recognized" | Node.js is not installed, or the window was opened before installing it. Open a new Command Prompt, or restart the PC. |
| "npm.ps1 cannot be loaded because running scripts is disabled" | You are in PowerShell. Use Command Prompt (`cmd`) as this guide does. |
| "Too Many Requests" during `npm run backfill` | Yahoo Finance is slowing requests; the app waits and retries. If it stops, wait 10 minutes and run the same command again: it is safe to repeat. |
| The web page opens but shows errors or no prices | The server window was closed or shows an error. Start it again (Everyday use, step 2) and read its last lines. |

Still stuck? Open an issue on this repository with a screenshot of the Command Prompt window
and the full error text.
