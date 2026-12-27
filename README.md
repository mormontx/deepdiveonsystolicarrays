# Von Neumann Bottleneck vs. Systolic Array — Interactive Simulation

This is a dependency-free static website. The runtime consists of these files:

- `index.html` — entry point
- `styles.css` — styles
- `simulation.js` — simulation core
- `app.js` — interface logic
- `galaxy.jpg` — banner image

All asset references are relative (`styles.css`, `simulation.js`, `app.js`, `galaxy.jpg`), and there is no build step, package install, or external service to configure.

## Run it locally

Unzip the archive, open a terminal in the extracted folder, and serve it with any static server. For example:

```sh
python3 -m http.server 8080
```

Then open the URL the server prints in your browser. The entry point is `index.html`.

Avoid opening `index.html` directly via `file://`; browsers restrict local file access, so serve the folder over HTTP instead.

## Share it

Drag the extracted folder onto a static host such as Netlify Drop. No server-side code is needed.

## Optional tests

The `tests/` folder contains the optional Node.js test suite for the simulation core. With Node.js installed, run this from the extracted folder:

```sh
node --test tests/simulation.test.js
```

The website itself does not need Node.js or these tests to run.
