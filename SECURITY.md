# Security policy

## Supported versions

obsurve has no release branches yet. Security fixes land on `main`, so run the latest `main`.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub instead: open the repository's **Security** tab and choose **Report a vulnerability**, or go straight to <https://github.com/sahanaa0420/obsurve/security/advisories/new>.

Include what you found, how to reproduce it, and what an attacker could do with it. The maintainers will reply in the advisory, keep you updated while a fix is prepared, and credit you when it is published unless you prefer not to be named.

## Running obsurve safely

obsurve stores telemetry, which can contain SQL, URLs and other sensitive values. The [Security section of the README](README.md#security) covers the token, the bind address and TLS.
