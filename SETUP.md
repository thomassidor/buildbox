# Setting up your box

From nothing to a first answer in the Claude app, in a browser. You don't need a terminal, and you don't have to make up a password or change a setting. On a Synology NAS that already runs, it takes about 15 minutes, and most of that is waiting.

**What you need**

- **A paid Claude plan** (Pro, Max, Team or Enterprise), and the Claude app on your phone or [claude.ai/code](https://claude.ai/code) in a browser. On a Team or Enterprise plan, an owner first has to turn on Remote Control at [claude.ai/admin-settings/claude-code](https://claude.ai/admin-settings/claude-code). An API key doesn't work.
- **A machine that's always on, with Docker.** These steps are for a Synology NAS. For anything else, start at [Another machine with Docker](#another-machine-with-docker). Claude Code asks for 4 GB of memory and a 64-bit Intel, AMD or ARM processor.
- **Your phone or computer on the same network** as that machine, for the setup only.
- **A GitHub account**, if you want to work on private repos, push, or open pull requests. It can wait.

A NAS that's still in its box comes first: [A new NAS](#a-new-nas).

## On a Synology NAS

### 1. Install Container Manager

Open DSM (the NAS's own web pages) → **Package Center** → search **Container Manager** → **Install**.

*You should see* Container Manager in the main menu. If Package Center doesn't have it, update DSM to 7.2 or later (Control Panel → Update & Restore). If it still isn't there, this model can't run containers.

### 2. Make a folder

**File Station** → open `docker` (Container Manager made it) → **Create** → **Create folder** → `buildbox`.

### 3. Copy the container's description

Open [compose.yaml](https://github.com/thomassidor/buildbox/raw/main/compose.yaml), select everything and copy it. There is nothing in it to change.

### 4. Create the project

1. **Container Manager** → **Project** → **Create**.
2. **Project name**: `buildbox`. **Path**: **Set Path** → `docker/buildbox`. **Source**: **Create docker-compose.yml**, and paste what you copied.
3. **Next**. Leave the web portal off, **Next**, then **Done**.

*You should see* a window with the progress, which ends with `Exit Code: 0`. The first time takes a few minutes, as it downloads about 1 GB.

### 5. Open the setup page

1. Open `http://<your NAS's address>:4399`. It's the address you use for DSM, with `4399` instead of `5000` or `5001`, and `http`, not `https`.
2. It asks for a **setup code**, which shows that the box is yours. Find it in **Container Manager** → **Container** → select `buildbox` → **Details** → **Log**, on the line with `SETUP CODE`. Type it on the page.

*You should see* the steps below on one page. Step 1 there says what is still being installed, which takes a few minutes.

![The setup page: the setup code, then Claude's login, then GitHub's](website/setup.png)

### 6. Log in to Claude

1. **Log in and turn on Remote Control**, then **Open Claude's login page**. Log in there with the account you use in the Claude app, and approve.
2. That page shows a code. Copy it, go back to the setup page, paste it and tap **Log in**.

Remote Control is what lets the Claude app start sessions on the box. Whoever is signed in to this Claude account can then run commands on it, so protect that account well.

*You should see* "The Claude app can reach this box" within a minute.

### 7. Log in to GitHub, or skip it

**Log in to GitHub** shows a short code. Copy it, **Open GitHub**, enter it and approve. The page goes on by itself. Then **Finish setup**, which closes the page.

### 8. Start your first session

1. In the Claude app, go to **Code** and pick the device `buildbox`, folder `buildbox` (or do the same at [claude.ai/code](https://claude.ai/code)).
2. Ask: *Is this box working? What can I do with it?*

**When it answers, your box works.** Now add a repo of your own: *Add my repo your-name/your-repo to the box.* A little later, it's a folder of its own to start sessions in.

From then on, any session also takes things for later: *Put on the list for your-repo: …* Start what you pick, and each task ends with a pull request. [Using it](README.md#using-it) and [Tasks](README.md#tasks) in the README say what else you can ask.

## If something goes wrong

| What you see | What to do |
|---|---|
| Creating the project fails with `port is already allocated` | Something else on the machine uses a port from 4300 to 4399. Stop that, or take a smaller range that has 4399 in it, such as `"4390-4399:4390-4399"`, in the YAML. |
| `Bind mount failed: … does not exist` | The folder from step 2 isn't there, or the project has another path. |
| The setup page doesn't open | Wait two minutes after step 4. Check that the address starts with `http://` and that you're on the same network, not on mobile data or a guest network. If the NAS's firewall is on (Control Panel → Security → Firewall), allow port 4399. The container's log says if the page couldn't open. |
| The container's log says `that failed … Does this machine have internet access?` | The box can't reach GitHub. Check the NAS's network and DNS settings (Control Panel → Network). It tries again by itself. |
| The log has no setup code | It's on a line of its own, near the start. Open the setup page again: the code is then written to the log once more. A restart of the container makes a new one. |
| The page says it couldn't install something | It shows the reason. It tries again every 5 minutes. |
| "That code wasn't accepted" | Codes work once and not for long. Take the new link and copy the whole code. |
| "Remote Control doesn't connect" | Claude's own words are below it. On a Team or Enterprise plan, an owner has to turn Remote Control on. |
| `buildbox` isn't in the Claude app | Check that the app is signed in to the same account as the box, and close and reopen it. |
| The setup page is back, weeks later | Claude's login has ended. Log in again, with the new code from the log. |
| Something else, and sessions still work | Ask one: *Why doesn't web-app come up?* It can read the box's logs. |

For more, open the files in `docker/buildbox/buildbox/state/` in File Station: `rc.log` (what started, stopped and failed) and `install.log`.

## Afterwards

### From other devices

The Claude app and claude.ai/code reach the box from anywhere, without a VPN or an open port on your router: the box connects outwards. Only the web apps you run on it (ports 4300-4399) and the setup page need the home network, or a VPN to it. Don't forward those ports on your router.

### Updating

- **buildbox** updates itself every hour, and **Claude Code** updates itself too. Sessions use the new Claude Code after a restart: Container Manager → **Project** → `buildbox` → **Action** → **Restart**. Open sessions end. Tasks that were running then show as `stopped`: ask a session to start them again, and they go on where they were.
- **The container's base system** rarely needs it. Back up the folder first. Then **Action** → **Stop**, **Clean** and **Build** make a new container from a fresh download. Your logins, repos and settings are in the folder, not in the container.

### Backing up

Everything is in the folder `docker/buildbox`. Back it up with **Hyper Backup** (select the shared folder `docker`). Turn on encryption there: `home` in that folder has the logins to Claude and GitHub, and whoever has those can use them. What you pushed to GitHub is there as well.

### Restoring, or moving to another machine

1. Stop the old box if it still runs, as two with the same logins get in each other's way.
2. Install Container Manager (step 1) and put the folder back as `docker/buildbox`.
3. Create the project (step 4). DSM finds the `compose.yaml` in the folder and offers to use it: **OK**.

The repos, the task list and the settings are as they were. If a login has ended since the backup, the setup page opens again.

### Stopping for good

Container Manager → **Project** → `buildbox` → **Action** → **Stop**, then **Delete**. Then delete the folder `docker/buildbox` in File Station. To end the logins too, remove GitHub CLI on GitHub (Settings → Applications → Authorized OAuth Apps), and the box's login in your Claude account's settings.

## Another machine with Docker

Any always-on machine with Docker Compose works the same way. The automatic test installs a box like this on Linux. Docker Desktop on Windows or macOS hasn't been tried.

1. In a terminal:
   ```
   mkdir buildbox && cd buildbox
   curl -fsSLO https://github.com/thomassidor/buildbox/raw/main/compose.yaml
   docker compose up -d
   ```
2. Open `http://<the machine's address>:4399` (on the machine itself: `http://localhost:4399`). `docker logs buildbox` shows the setup code.
3. Go on with [step 6](#6-log-in-to-claude).

For a new container: `docker compose pull && docker compose up -d --force-recreate`. To back up: `docker compose stop`, copy the folder as root (`sudo cp -a` or `sudo tar`, which keep the owners), and `docker compose start`.

## In a terminal instead

The setup page and `rc.sh login` do the same. For the second, open a terminal in the container:

- **over SSH**, where pasting works: Control Panel → **Terminal & SNMP** → **Enable SSH service**. Connect to the NAS with your DSM user, then `sudo docker exec -it buildbox bash`; or
- **in DSM**: Container Manager → **Container** → `buildbox` → **Action** → **Open terminal** → **Create**, and type `bash`.

Then:

```
/work/buildbox/rc.sh login
/work/buildbox/rc.sh clone https://github.com/you/your-repo.git
/work/buildbox/rc.sh list
```

`login` ends with `== done` and closes the setup page. `list` shows `running` for each folder, or `failing` with the reason if it's the login. To never have the setup page, put `SETUP_PORT: "0"` under `environment:` in the YAML before you create the project.

## A new NAS

1. **Find it.** Connect it to your router and switch it on. Open **find.synology.com** on the same network, or look for `DiskStation` or `Synology` in your router's list of devices and open `http://<its address>:5000`.
2. **Install DSM.** Choose **Install** and let it download the newest version. This erases the drives and takes about 10 minutes.
3. **Create the administrator account** with a strong password. You can skip QuickConnect.
4. **Make a volume.** Storage Manager → **Create** storage pool → SHR → choose the drives → **Btrfs**, maximum size. Wait until the volume says *Healthy*.

Then go on with [step 1](#1-install-container-manager).
