# mm-experimental-dev-project-template

Template project for citizen developers to start new applications in a standardized way.

This repository provides starter files and includes the shared CI/CD component from the catalog.

## Apache Routes

`APACHE_ROUTES` maps public Apache paths to Docker host ports. Each line uses:

```text
/path/=PORT_VARIABLE_OR_NUMBER
```

The default file is only an example and must be changed before deployment. The pipeline validates that `/` is mapped and that the resolved ports are available on the deployment host.

For frontend applications that proxy API calls themselves, expose only the frontend through Apache:

```text
/=FRONTEND_PORT
```

Use a direct Apache `/api/` route only when the backend accepts the public `/api/...` prefix or the proxy layer explicitly rewrites that prefix.

Recommended naming convention:

- `FRONTEND_PORT` for `/`
- `API_PORT` for `/api/` only when Apache routes API traffic directly
- `MCP_PORT` for MCP services
- route-specific names such as `ADMIN_PORT` for additional public interfaces

## GitLab File Variables

Use `ENV_FILE` for runtime and deployment `.env` values. If the tool has built-in login users, use a separate `APP_PASSWORDS` GitLab `File` variable with one `username:password` pair per line. Do not put `APP_PASSWORDS` inside `ENV_FILE`.
