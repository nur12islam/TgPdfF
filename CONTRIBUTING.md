# Contributing

Contributions are welcome. Please open an issue before making a large or
behavior-changing contribution so the scope can be discussed.

## Development workflow

1. Fork the repository and create a focused branch.
2. Install dependencies with `npm ci`.
3. Make the smallest change that addresses the issue and add or update relevant
   documentation.
4. Run `npm run lint` and `npm run check`.
5. Open a pull request with a clear description, rationale, and testing notes.

Do not include `.env`, `auth_info/`, `sent_pdfs.json`, bot tokens, WhatsApp
credentials, or personal chat content in issues, pull requests, logs, or
commits. Be respectful and follow the project's [Code of Conduct](CODE_OF_CONDUCT.md).

## Commit and pull request guidance

- Keep changes focused and use descriptive commit messages.
- Explain user-visible changes and any configuration changes.
- Add tests when practical for new or changed behavior.
- Do not commit generated dependency directories or local session files.
