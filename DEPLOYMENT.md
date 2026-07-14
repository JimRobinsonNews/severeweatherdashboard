# Deployment

Document the application-specific deployment procedure here.

Include the steps required to prepare the target environment, build or package the application, deploy it, and verify the rollout.

## Variable Inventory

Document each required deployment key here:

- `ENV_FILE`: GitLab `File` variable containing runtime and deployment `.env` values
- `EXTERNAL_DOMAIN`: always required
- `FRONTEND_PORT`: required when `APACHE_ROUTES` maps `/` to `FRONTEND_PORT`
- `API_PORT`: required only when `APACHE_ROUTES` maps `/api/` directly to the API service
- any additional route-specific port variables such as `ADMIN_PORT`
- `APP_PASSWORDS`: optional GitLab `File` variable for tools that bootstrap login users
- any additional GitLab `File` variables required for application secrets

## APP_PASSWORDS

Use `APP_PASSWORDS` only for application login credentials. Keep it separate from `ENV_FILE`.

Expected format:

```text
admin:replace-with-strong-password
user:replace-with-another-strong-password
```

The first valid line should become the admin account unless the application documents a different role model. Later valid lines should become standard users. Blank lines and lines beginning with `#` may be ignored by the application.

## Route Ownership

Document whether public `/api/...` requests are handled by Apache directly or by the frontend reverse proxy.

For apps where the frontend proxies API calls and strips the `/api` prefix, `APACHE_ROUTES` should normally contain only:

```text
/=FRONTEND_PORT
```

Do not keep `/api/=API_PORT` unless the backend accepts the public `/api/...` path or the Apache route explicitly rewrites it.
