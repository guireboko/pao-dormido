# Changelog

## 0.1.0

First version of pao-dormido.

- Opens the old build in a browser, swaps in the new one under the open tab, clicks the links and compares each click with the same click before the deploy.
- Reports missing files, HTML sent in place of a file, uncaught errors, blank pages, dead clicks and reload loops, and whether a reload helps.
- `--static` compares the two folders without a browser.
- `--keep` tests a host that keeps old files.
- `serveDeploy`, `walk` and `compare` for your own tests.
