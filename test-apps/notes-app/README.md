# Jotter

Jotter is a tiny note-taking web app: create an account, write notes, pin the
important ones, and find any note instantly with search.

It exists as a test target for DemoPilot (an app whose features sit behind a
login), so it has no dependencies and keeps all data in memory.

## Run

```bash
PORT=3000 node server.js
```

Then open http://localhost:3000/. You need an account: use **Create account**
on the sign-in page. Accounts and notes are lost when the server stops.

## Features

- Sign up and sign in (cookie session)
- Write a note with a title and a body
- Pin notes to keep them at the top
- Search notes by title or text, results update as you type
- Delete notes
