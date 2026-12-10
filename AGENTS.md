# GasTa — repository instructions

Read [mobile/AGENTS.md](mobile/AGENTS.md) and [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md) for the current system contracts and verification requirements.

## Vercel deployment policy

Never deploy to Vercel automatically.
Do not run `vercel`, `vercel deploy`, or `vercel --prod` unless explicitly requested by the user.

This also applies to deployment creation, promotion, production alias changes, or equivalent publishing through the Vercel API or another tool. Requests to fix code, test a feature, continue work, or build an APK do not authorize a Vercel deployment.

Prepare and verify changes locally. Publish only when the user explicitly requests deployment.

Keep GitHub automatic deployments enabled. Do not disable the Git integration or Git-triggered deployments unless the user explicitly requests that change. Intentional, user-authorized pushes may continue to trigger the existing GitHub deployment workflow.

## Android builds

Do not build another APK until the user explicitly requests an APK build.
