# Deploying to Railway

The app is a normal always-on Node server plus a Python script, so it runs in a Docker container.
Railway builds the included `Dockerfile` automatically.

## 1. Put the project on GitHub
Install Git, make an empty repo on github.com (no README), then in the project folder:

    git init
    git add .
    git commit -m "Garbage Detection System"
    git branch -M main
    git remote add origin https://github.com/<your-username>/<repo-name>.git
    git push -u origin main

(`.gitignore` keeps your local database and uploads out of the repo.)

## 2. Create the Railway project
1. Sign up at railway.com with **GitHub** (this also gives you full network access on the trial).
2. **New Project -> Deploy from GitHub repo** -> pick your repo. Railway detects the `Dockerfile` and starts building.
   The first build takes a few minutes (it installs OpenCV).

## 3. Add a volume so reports survive restarts (important)
1. In the project, click your service -> **Settings -> Volumes** (or right-click the canvas -> **Add Volume**).
2. Attach a volume to your service with the mount path **`/app/storage`**.
3. Railway redeploys. The database, photos and masks now live on the volume.

## 4. (Optional) Demo data
Service -> **Variables** -> add `SEED_DEMO` = `1`. It adds 8 demo reports on startup (it never duplicates them).
Remove the variable later if you don't want them.

## 5. Get a public URL
Service -> **Settings -> Networking -> Generate Domain**. Open the link. First load after idle may take a few seconds.

## If something goes wrong
* **Build fails:** open the service's **Deployments -> Build logs** and send me the last 20 lines.
* **App starts but uploading a photo fails:** check **Deploy logs**. The error message from the app is shown on the page too.
* **Out of memory (service restarts when analysing):** the free plan allows 0.5 GB RAM. Lower `MAX_SIDE` in `ai/segment.py` from 640 to 480.
* **Reports vanish after redeploy:** the volume is not attached at `/app/storage`.
* **Map is grey:** the browser needs internet for the map tiles (not a server problem).

## Notes
* Free-plan limits (as of Dec 2026): $5 credit/month, 0.5 GB RAM, services sleep when idle. Check railway.com/pricing.
* Anyone with the URL can submit reports and see all reports with their names/emails in the dashboard. For a public demo,
  use fake details, or restrict the dashboard before sharing widely.
