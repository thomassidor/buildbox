# A browser beside the box

A container with a Chrome of its own, for agents that need a website you're signed in to. You sign in yourself, once, from your phone. It is a second Container Manager project beside the box, not part of it, and you don't have it until you add it.

It only does what a **project** allows: a project signs a *pass* for each page, by its own rules (which sites, how many pages a day). [familykeeper](https://github.com/thomassidor/familykeeper) does, to read archives in its research rounds within their limits.

## What holds

- **It opens only pages it has a pass for.** A pass is good for one page, once, for a few minutes. A link, a form, a script or a redirect that leads elsewhere is stopped, and the answer names the address.
- **It never reaches your home network.** It connects to websites only.
- **You sign in, nobody else.** The sign-in page is there only for the minutes it's asked for. It opens with a code that works once and is written only in this container's log, so a session on the box can't use your sign-ins through it, even with the token below. Agents can't fill in a form with a password. What you type isn't logged.
- **It's locked down.** Its own user, no capabilities, a read-only file system, none of the NAS's folders. The sign-ins are in a Docker volume the box can't see.

What it can't promise:

- **Whoever controls Docker on the NAS can reach the sign-ins**, and read the code in the log. That includes every session, if you gave the box [the Docker socket](../README.md#tools-on-the-box). Tell your sessions that they never do: what that section has you write down covers it.
- **A session may still be misled** by what a page says. It can then only open what the project gives a pass for, but on those pages it is signed in as you. The browser doesn't press buttons whose name begins with *Save*, *Delete*, *Buy* and the like, in English, Danish, Norwegian, Swedish, German, Dutch, French, Spanish, Portuguese, Italian and Polish. For a site in another language, or with other words, add those to `BROWSER_NEVER_PRESS` in its YAML (`"tallenna, poista"`). That is a safeguard against accidents, not a wall.
- **Read a site's terms before you sign in to it here.** Some forbid automated reading or AI tools, also with your own account, and may close it.

## Setting it up

1. **Get the project's public key** (43 characters). In familykeeper, the research status says it.
2. **Make the token.** Ask a session in the folder where the browser will be used to run this there, with your NAS's address:

   ```sh
   node /work/buildbox/browser/connect.mjs http://192.168.1.10:4451
   ```

   It puts the token in Claude Code's settings for that folder, and prints the line for the next step, which has only the token's hash. With [a settings folder](../README.md#a-settings-folder-of-your-own), buildbox is in there instead of in `/work/buildbox`.
3. **Create the project.** Container Manager → Project → Create, name `buildbox-browser`, path `docker/buildbox-browser`, and paste [compose.yaml](compose.yaml) with the three values filled in.
4. **Sign in.** Start a new session in that folder and ask: *open the sign-in page for archive.example*. Open the address it gives on your phone and accept the warning about the certificate, which was made on your own NAS. The code is in Container Manager → Container → `buildbox-browser` → Log. Sign in, and press **Done**.

To be signed out everywhere, ask a session to *forget the sign-ins of the browser*. To update, stop the project and build it again: it fetches the newest image, and the sign-ins stay. Don't do it while agents are using the browser.

Chrome runs only while it's used, and takes about 1 GB with a few pages open. Its own sandbox needs something many NAS systems don't have; the log says so, and then the container alone holds it.

## Giving passes from a project of your own

Make an Ed25519 key pair, keep the private key where sessions can't read it (whoever has it can open any page, signed in as you), and put the public key in `BROWSER_KEYS`. After your rules have allowed a page:

```js
import crypto from 'node:crypto';

const publicKey = crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x; // for BROWSER_KEYS

function pass(url, domains) {
  const body = Buffer.from(JSON.stringify({
    u: url,
    d: domains, // where a redirect may lead, their subdomains included
    e: Date.now() + 180_000, // when it ends: at most 10 minutes from now
    n: crypto.randomUUID(), // makes it good once
  })).toString('base64url');
  return `${body}.${crypto.sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}
```

The agent gives the pass to the tool `open`, or to `click` for a form it filled in. Give your agents only `open`, `read`, `fill`, `click`, `act`, `look` and `close` of the server `buildbox-browser`: `sign_in_page` and `forget_sign_ins` are for you to ask for.

To keep a picture of a page that is open, such as a scan in a viewer that has no address of its own, sign another pass and give it to `look` as `keep`. Its JSON is `{ k: 'keep', u, p, e, n }`: `p` is the page the picture has to be of, and `u` an address of yours with a secret in it that works once. The browser sends the JPEG there with a POST and passes your answer (a line of text) on to the agent.

## Testing a change

`npm ci && npm test` here, with `BROWSER_EXE` naming a Chrome or Chromium (without one, those tests are skipped). GitHub Actions also builds the image and starts it locked down (`check-image.mjs`). A merge to `main` that changes this folder publishes `ghcr.io/thomassidor/buildbox-browser`.
