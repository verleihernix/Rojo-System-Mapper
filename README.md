# Rojo System Mapper

## Mapping
| VS Code | Roblox |
|---|---|
| src/Systems/X/Client | ReplicatedStorage/Client/Systems/X (Script, Client) |
| src/Systems/X/Server | ServerScriptService/Systems/X (Script, Server) |
| src/shared | ReplicatedStorage/Shared |
| src/client-mod | ReplicatedStorage/Client/Modules |
| src/server-mod | ServerScriptService/Modules |

`init.luau` in Client/Server is renamed to `init.client.luau` / `init.server.luau`.

## Requires
String requires that are valid in Roblox (`./`, `../`, `@self`, `@game`) are kept as written.

Shortcuts (`@shared/`, `@client/`, `@server/`, `@systems/`) and file system paths are
converted on save: relative inside the same service, `@game/...` across services.

Requires are updated when you move or rename files in the VS Code explorer.
Not detected: dynamically built paths and moves made outside of VS Code.
