# Small Stories

A tiny blog project with user accounts, post creation/editing/deletion, comments, a REST API, and a local JSON database. It uses only Node.js built-in modules, so there are no packages to install.

## Run it

1. Install Node.js (v18+ recommended) if it is not already installed.
2. From this folder, run:
   ```
   npm start
   ```
   You can also start it directly with `node server.js` (or `npm.cmd start` in Windows PowerShell if script execution policy blocks `npm.ps1`).
3. Open [http://localhost:3000](http://localhost:3000).

To run on a different port, use `PORT=3001 node server.js` in macOS/Linux, or `$env:PORT=3001; node server.js` in Windows PowerShell.

The app creates `data/blog.json` the first time it starts. Keep that file to retain your accounts, stories, and comments. Authentication sessions last until the server restarts.

## API routes

- `POST /api/register` and `POST /api/login`
- `GET /api/me` and `POST /api/logout`
- `GET /api/posts` and `POST /api/posts`
- `GET /api/posts/:id`, `PUT /api/posts/:id`, and `DELETE /api/posts/:id`
- `GET /api/posts/:id/comments` and `POST /api/posts/:id/comments`

Passwords are stored as salted scrypt hashes. This is a learning project; the JSON file is intended for local use, not concurrent production traffic.

## Screenshots

### Home page

![Small Stories home page](public/images/small-stories-home.png)

### Login dialog

![Small Stories login dialog](public/images/small-stories-login.png)
