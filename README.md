# Chatbot

A web app for Meta Ray-Ban Display glasses. Ask a question, or take a photo and ask about it. Claude answers, and each person uses their own Claude API key.

Chatbot is independent. It isn't made or endorsed by Anthropic or Meta.

## How it works

- The glasses call the Claude API directly, so questions, photos and keys don't pass through any server of ours. The person using it pays Anthropic for their own use.
- To connect a key, the glasses show a six-character code. The person opens `/setup` on their phone and enters the code and their key. The phone encrypts the key for those glasses, and a small setup service passes the encrypted copy on.
- The key is stored on the glasses, unencrypted, until they choose **Settings**, then **Remove key and chats**.

## Web search

Claude looks things up when an answer may have changed, such as fixtures, news or weather, and the answer names its sources. A cheaper model does the searching. A question that needs it costs the person asking 1 to 3 US cents. Dates follow the glasses' time zone. Web search has to be allowed in the person's Claude Console.

## Run it

    npm install
    npm run dev

Then open http://localhost:8788 for the glasses app and http://localhost:8788/setup for the phone page. Pages need HTTPS anywhere other than localhost.

## Host it

There are two parts:

- **The app** is a static site. GitHub Pages publishes it on every push to `main`, through `.github/workflows/pages.yml`. In the repository's settings, set Pages to deploy from GitHub Actions.
- **The setup service** is `server.js`, used once per person. `render.yaml` runs it on [Render](https://render.com): choose **New**, then **Blueprint**, and pick this repository. Run a single instance, because pairing codes are held in memory.

| Setting | Where | Meaning |
| --- | --- | --- |
| `PAIR_URL` | `build.js` | The setup service's address |
| `SITE` | `render.yaml` | The app's address, the only site allowed to use the setup service |
| `CONTACT` | GitHub Actions variable | How to reach you, shown on the privacy page |

The glasses ignore the page's own icon. They read `static/.well-known/meta-wearables-manifest.json`, which points to `static/glasses-icon.png`, a transparent shape that the glasses colour in.

Give the app an address of its own rather than a page on another site: keys are stored on the glasses under that address, and anything else on it could read them.

The models to choose from, and their instructions, are in `src/claude.js`.
