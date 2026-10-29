# Troubleshooting Guide

This guide helps you diagnose and resolve common issues when working with the Model Exchange Framework (MXF).

---

## Quick Diagnosis

### Check System Health

```bash
# Check if MXF server is running
curl http://localhost:3001/health

# Check Docker containers (if using Docker deployment)
docker ps

# View server logs
bun run docker:logs mxf-server
```

---

## Connection Issues

### Agent Cannot Connect to Server

**Symptoms:**
- Agent hangs on `connect()`
- Socket.IO connection timeouts
- "ECONNREFUSED" errors

**Solutions:**

1. **Verify server is running:**
   ```bash
   curl http://localhost:3001/health
   ```

2. **Check host and port configuration:**
   ```typescript
   const agent = await sdk.createAgent({
       // Ensure these match your server
       host: 'localhost',  // or your server IP
       port: 3001,         // default MXF port
       secure: false       // true for HTTPS
   });
   ```

3. **Check firewall rules:**
   - Port 3001 must be accessible
   - WebSocket connections must be allowed

4. **Verify MongoDB is running:**
   ```bash
   mongosh --eval "db.runCommand({ ping: 1 })"
   ```

### Authentication Failures

**Symptoms:**
- "Unauthorized" errors
- "Invalid API key" messages
- Agent registration fails

**Solutions:**

1. **Verify API key format:**
   ```typescript
   const agent = await sdk.createAgent({
       keyId: 'your-key-id',      // Must match server config
       secretKey: 'your-secret'   // Must match server config
   });
   ```

2. **Check environment variables:**
   ```bash
   echo $AGENT_API_KEY
   echo $JWT_SECRET
   ```

3. **Ensure domain key is valid:**
   ```typescript
   const sdk = new MxfSDK({
       domainKey: process.env.MXF_DOMAIN_KEY
   });
   ```

---

## Task Execution Issues

### Tasks Not Being Assigned

**Symptoms:**
- Tasks stay in "pending" state
- No agent picks up tasks
- TaskService not routing tasks

**Solutions:**

1. **Verify agent is in correct channel:**
   ```typescript
   // Agent must be in the channel where task was created
   const agent = await sdk.createAgent({
       channelId: 'target-channel'
   });
   ```

2. **Check task handling is enabled:**
   ```typescript
   const agent = await sdk.createAgent({
       disableTaskHandling: false  // Must be false (default)
   });
   ```

3. **Verify SystemLLM is enabled:**
   ```typescript
   const channel = await sdk.createChannel('channel-id', {
       systemLlmEnabled: true  // Required for task routing
   });
   ```

### Tool Execution Fails

**Symptoms:**
- "Tool not found" errors
- "Invalid parameters" messages
- Tool returns error instead of result

**Solutions:**

1. **Verify tool exists:**
   ```typescript
   const tools = await agent.listTools();
   console.log(tools.find(t => t.name === 'your_tool'));
   ```

2. **Check tool parameters against schema:**
   ```typescript
   // Use tool_validate before execution
   const validation = await agent.executeTool('tool_validate', {
       tool_name: 'messaging_send',
       parameters: { targetId: 'agent-1', content: 'Hello' }
   });
   ```

3. **Check allowedTools configuration:**
   ```typescript
   const agent = await sdk.createAgent({
       allowedTools: ['messaging_send', 'task_complete']
       // Agent can only use these tools
   });
   ```

### External MCP Tools Not Found

**Symptoms:**
- `Requested tools NOT FOUND in registry: <tool>` on every control loop cycle
- An external or channel MCP server's tools stop appearing after working earlier

**Solutions:**

1. **Use the raw tool name:**
   ```typescript
   // Process registration requires an administrator-authenticated MxfSDK.
   const { toolsDiscovered } = await sdk.registerChannelMcpServer(channelId, config);
   // toolsDiscovered -> ['game_move', 'game_status']

   await agent.updateAllowedTools(['game_move', 'game_status']);
   ```
   The registry's canonical form, `<serverId>__<toolName>` (a channel server's registry id is `<channelId>:<serverId>`), is accepted in allowlists too, but cannot be sent to an LLM — providers reject `:` in function names.

2. **Check whether the server lost its tools:**
   ```bash
   # Tools leaving the registry are logged per server
   grep "removed from the registry" server.log
   grep "exited unexpectedly" server.log
   ```
   A crashed server's tools are removed from the registry. With `restartOnCrash` it restarts and re-discovers them; exhausting `maxRestartAttempts` unregisters the server entirely, which is logged at error level.

3. **Re-register an evicted server:**
   ```typescript
   // The server must also have MXF_UNSAFE_STDIO_MCP_ENABLED=true.
   await sdk.registerChannelMcpServer(channelId, config);
   ```

4. **Check for a name collision:**
   An external tool whose raw name matches an internal MXF tool is never exposed to agents, and two servers offering the same raw name in one channel resolve to the lexicographically first server id. Both cases are logged at error level. Rename the tool on the external server.

---

## LLM Issues

### No Response from LLM

**Symptoms:**
- Agent doesn't respond to messages
- Control loop hangs
- "LLM timeout" errors

**Solutions:**

1. **Verify API key is set:**
   ```bash
   echo $OPENROUTER_API_KEY
   # Or for other providers:
   echo $OPENAI_API_KEY
   echo $ANTHROPIC_API_KEY
   ```

2. **Check provider configuration:**
   ```typescript
   const agent = await sdk.createAgent({
       llmProvider: 'openrouter',
       defaultModel: '~anthropic/claude-sonnet-latest',
       apiKey: process.env.OPENROUTER_API_KEY
   });
   ```

3. **Increase timeout if needed:**
   ```typescript
   const agent = await sdk.createAgent({
       requestTimeoutMs: 120000  // 2 minutes
   });
   ```

### Circuit Breaker Triggered

**Symptoms:**
- A tool result reading `Tool call blocked by circuit breaker: <tool> was not run because ...`
- A `CIRCUIT BREAKER ACTIVATED: blocked <tool> because ...` line in the client log
- Repeated tool failures before it

**What it blocks:** one call, before it runs, when that call repeats itself: the
same tool with the same arguments a third time in a row or a third time within
30 seconds, or the same tool a 15th time in a row with any arguments. For exempt
tools it is a 10th identical call in a row, or a 50th call in a row, and the
30-second check does not apply. Every other call still runs,
including the same tool with different arguments. In task mode `task_complete`
is never blocked. A blocked call is not counted as a call, and each task and
each message activation starts with a fresh breaker. Before 5.0.4 one repeated
call blocked every tool, `task_complete` included, for 30 seconds.

**Solutions:**

1. **Check for tool execution loops:**
   - Agent may be calling the same tool repeatedly
   - Review agent's system prompt for clarity

2. **Exempt specific tools from circuit breaker:**
   ```typescript
   const agent = await sdk.createAgent({
       circuitBreakerExemptTools: ['game_move', 'dice_roll']
   });
   ```

3. **Increase max iterations for game scenarios:**
   ```typescript
   const agent = await sdk.createAgent({
       maxIterations: 50  // Default is 10
   });
   ```

### Agent Loops Without Acting

**Symptoms:**
- Consecutive LLM turns with no text and no tool call
- Input tokens growing by a few tokens per turn until `maxIterations` is reached
- The task fails with "reached the N-iteration limit without calling task_complete"

**What the framework does:**

In the default prompt mode, a turn with no text and no tool call is followed by a
user message: "Your last response contained no text and no tool call. Call a tool,
or call task_complete if the task is done." Bare mode adds nothing. A task still
completes only when the agent calls `task_complete`; the framework never completes
a task from text or from silence.

**Unknown tool names:**

A call to a name no registered tool carries is rejected as `Unknown tool '<name>': a
tool by that name does not exist for agent '<id>' in channel '<channel>'.`, followed
by the closest tools the agent can call and, when it can call `task_complete`,
"Call task_complete to finish the task." A registered tool the credential does not
grant is still rejected as "not authorized", so a model can tell a misspelled name
from a forbidden tool.

---

## Memory Issues

### Memory Not Persisting

**Symptoms:**
- Agent forgets context between sessions
- Channel memory not shared
- Relationship memory empty

**Solutions:**

1. **Verify MongoDB connection:**
   ```bash
   mongosh $MONGODB_URI --eval "db.memories.countDocuments()"
   ```

2. **Check memory scope:**
   ```typescript
   // Agent memory (private)
   await agent.executeTool('agent_memory_write', {
       key: 'key',
       value: 'value',
       memorySection: 'notes'
   });

   // Channel memory (shared)
   await agent.mxfService.addSharedNote('key', 'value');
   ```

3. **Ensure memory service is initialized:**
   - Check server logs for memory service errors

### Meilisearch Search Not Working

**Symptoms:**
- `memory_search_*` tools return empty results
- "Meilisearch not available" warnings

**Solutions:**

1. **Verify Meilisearch is running:**
   ```bash
   curl http://localhost:7700/health
   ```

2. **Check environment variables:**
   ```bash
   echo $MEILISEARCH_HOST
   echo $MEILISEARCH_MASTER_KEY
   echo $ENABLE_MEILISEARCH
   ```

3. **Force reindex if needed:**
   ```bash
   bun run docker:meilisearch:reindex
   ```

---

## WebSocket Issues

### Connection Drops

**Symptoms:**
- Agents disconnect unexpectedly
- "Heartbeat timeout" messages
- Reconnection loops

**Solutions:**

1. **Check network stability:**
   - WebSockets require stable connections
   - Proxy/firewall may drop idle connections

2. **Verify heartbeat settings:**
   - Default: 30-second intervals, 5-minute timeout
   - Server logs show heartbeat status

3. **Enable auto-reconnect:**
   ```typescript
   const agent = await sdk.createAgent({
       autoReconnect: true,
       reconnectAttempts: 5,
       reconnectDelay: 2000
   });
   ```

---

## Docker Deployment Issues

### Container Won't Start

**Symptoms:**
- Docker container exits immediately
- "Port already in use" errors
- Service health checks fail

**Solutions:**

1. **Check port conflicts:**
   ```bash
   lsof -i :3001
   lsof -i :27017
   lsof -i :7700
   ```

2. **View container logs:**
   ```bash
   docker logs mxf-server
   docker logs mongodb
   docker logs meilisearch
   ```

3. **Rebuild containers:**
   ```bash
   bun run docker:rebuild
   ```

### MongoDB Connection Failed

**Symptoms:**
- "MongoNetworkError" in logs
- Database operations timeout
- "Authentication failed" errors

**Solutions:**

1. **Verify MongoDB is accessible:**
   ```bash
   docker exec -it mongodb mongosh --eval "db.runCommand({ ping: 1 })"
   ```

2. **Check connection string:**
   ```bash
   echo $MONGODB_URI
   # Should be: mongodb://localhost:27017/mxf
   ```

3. **Reset MongoDB if needed:**
   ```bash
   bun run docker:down
   bun run docker:clean
   bun run docker:up
   ```

---

## Performance Issues

### Slow Response Times

**Symptoms:**
- Agent responses take > 10 seconds
- High latency on tool execution
- Dashboard shows slow metrics

**Solutions:**

1. **Check LLM model selection:**
   - Use faster models for observation phase
   - Consider haiku/3.5-sonnet for quick responses

2. **Enable caching:**
   ```bash
   VALIDATION_CACHE_ENABLED=true
   ```

3. **Optimize context window:**
   ```typescript
   const agent = await sdk.createAgent({
       maxHistory: 20,        // Limit conversation history
       maxMessageSize: 50000  // Limit message size
   });
   ```

### High Memory Usage

**Symptoms:**
- Server crashes with OOM errors
- Docker containers restart frequently
- MongoDB uses excessive memory

**Solutions:**

1. **Limit Meilisearch memory:**
   ```bash
   MEILI_MAX_INDEXING_MEMORY=1GB
   ```

2. **Configure Redis limits:**
   ```bash
   # In docker-compose.yml
   redis:
       command: redis-server --maxmemory 256mb
   ```

3. **Clean up old data:**
   ```bash
   bun run cleanup:db
   ```

---

## Debug Mode & Logging

MXF provides a unified Logger utility for both server and client (SDK) components. By default, logging is **disabled** to keep output clean, especially for demos.

### Logger Configuration

The Logger is located at `packages/core/src/utils/Logger.ts` and supports separate server/client logging pathways.

**Default Configuration (non-error logging disabled):**
```typescript
const LOGGING_CONFIG = {
    server: {
        enabled: false,  // Server non-error logging off by default
        level: 'debug'
    },
    client: {
        enabled: false,  // Client non-error logging off by default
        level: 'debug'
    }
};
```

**Errors are always written.** `logger.error()` ignores the `enabled` flag, so a
consumer who never calls `enableServerLogging()` still sees failures. Only
`warn`/`info`/`debug`/`trace` are gated. (Errors used to be suppressed along with
everything else, which meant a server whose startup validation threw before it had
enabled logging exited with no output at all.)

### Log level resolution

Two levels apply and both are honoured — **the more restrictive one wins**:

| Level | Set by | Purpose |
|-------|--------|---------|
| Target level | `enableServerLogging('info')`, `configureLogging(...)` | Application-wide ceiling |
| Instance level | `new Logger('warn', 'MyService')`, `logger.setLevel('warn')` | Turns one noisy component down |

```typescript
enableServerLogging('debug');                      // ceiling: debug
const quiet = new Logger('warn', 'NoisyService');  // this component: warn

quiet.info('suppressed');   // instance level is more restrictive
quiet.warn('printed');
```

An unknown level string throws rather than being ignored, so
`new Logger('MyService')` — passing a context where the level belongs — fails
immediately instead of silently logging at an undefined level.

### Enabling Logging

#### Method 1: Convenience Functions (Recommended)

Import and call the convenience functions to enable logging:

```typescript
import {
    enableClientLogging,
    disableClientLogging,
    enableServerLogging,
    disableServerLogging
} from '@mxf-dev/core/utils/Logger';

// Enable client logging (SDK/agent side)
enableClientLogging();           // Default: 'debug' level
enableClientLogging('info');     // Specific level

// Enable server logging (server side)
enableServerLogging();           // Default: 'debug' level
enableServerLogging('warn');     // Only warnings and errors

// Disable logging when done
disableClientLogging();
disableServerLogging();
```

#### Method 2: Full Configuration

For more control, use `configureLogging()`:

```typescript
import { configureLogging } from '@mxf-dev/core/utils/Logger';

// Enable both server and client logging
configureLogging({
    server: {
        enabled: true,
        level: 'debug'
    },
    client: {
        enabled: true,
        level: 'info'
    }
});

// Enable only client logging
configureLogging({
    client: {
        enabled: true,
        level: 'debug'
    }
});
```

### Log Levels

Available log levels (from most to least severe):

| Level | Value | Description |
|-------|-------|-------------|
| `error` | 0 | Error conditions |
| `warn` | 1 | Warning conditions |
| `info` | 2 | Informational messages |
| `debug` | 3 | Debug-level messages |
| `trace` | 4 | Detailed trace messages |

### Using the Logger

```typescript
import { Logger, logger } from '@mxf-dev/core/utils/Logger';

// Use the default singleton logger (server target)
logger.info('Server started');
logger.debug('Processing request', { requestId: '123' });
logger.error('Connection failed', error);

// Create a custom logger with context
const myLogger = new Logger('debug', 'MyService', 'server');
myLogger.info('Service initialized');

// Create a client-side logger
const clientLogger = new Logger('debug', 'AgentHandler', 'client');
clientLogger.debug('Agent connected');

// Create child loggers with sub-context
const childLogger = myLogger.child('SubComponent');
childLogger.info('Sub-component ready');
// Outputs: [timestamp][SERVER][INFO][MyService:SubComponent] Sub-component ready
```

### Log Output Format

Logs include timestamp, target (SERVER/CLIENT), level, and optional context:

```
[2025-01-26T10:30:00.000Z][SERVER][INFO][ChannelService] Channel created
[2025-01-26T10:30:01.000Z][CLIENT][DEBUG][AgentHandler] Message received
```

### Logging in Demos and Tests

For demos, keep logging disabled by default. Enable only when debugging:

```typescript
// At the top of your demo file, before any other imports
import { enableClientLogging } from '@mxf-dev/core/utils/Logger';

// Enable logging only when needed
if (process.env.DEBUG_DEMO) {
    enableClientLogging('debug');
}

// Rest of your demo code...
```

**Run demo with logging:**
```bash
DEBUG_DEMO=true bun run demo:your-demo
```

### Best Practices

1. **Keep logging disabled in production demos** - Default is disabled for clean output
2. **Use appropriate log levels** - Don't use `debug` for everything
3. **Add context** - Create loggers with context strings for easier filtering
4. **Use child loggers** - Create child loggers for sub-components
5. **Follow the target pathway** - Use `'client'` target for SDK code, `'server'` for server code

---

## Getting Help

If you're still experiencing issues:

1. **Check existing issues:** [GitHub Issues](https://github.com/BradA1878/model-exchange-framework/issues)
2. **Ask the community:** [GitHub Discussions](https://github.com/BradA1878/model-exchange-framework/discussions)
3. **Review documentation:** [Full Documentation](./index.md)

When reporting issues, include:
- MXF version
- Node.js version
- Operating system
- Relevant error messages
- Steps to reproduce
