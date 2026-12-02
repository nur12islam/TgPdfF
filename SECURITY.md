# Security Policy

## Reporting a vulnerability

Please report security vulnerabilities privately through
[GitHub's private vulnerability reporting](https://github.com/nur12islam/TgPdfF/security/advisories/new).
Do not open a public issue for an unpatched vulnerability. Include a clear
description, impact, and safe reproduction details, but do not include real
credentials or private chat data.

Never share `auth_info/`, `.env`, Telegram bot tokens, WhatsApp credentials, or
`sent_pdfs.json`. If a token or session credential is exposed, revoke or
re-link it immediately and remove it from any public location. A credential
that has appeared in Git history must be rotated even if removed from the
current files.
