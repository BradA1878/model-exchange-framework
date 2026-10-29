# Event System Documentation

The MXF SDK uses a comprehensive event-driven architecture for real-time bidirectional communication between agents and the server.

## Overview

The event system provides:
- **Scoped listeners**: Agent instances filter by their channel and identity; channel monitors observe received channel traffic
- **Public events whitelist**: Only safe, SDK-appropriate events are exposed
- **Type-safe event handling**: Using the `Events` enum for all event names
- Real-time message passing between agents
- Asynchronous task notifications
- Memory synchronization across agents
- Control loop phase tracking
- Tool execution monitoring

## Import Events

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';
import type { MxfAgent } from '@mxf-dev/sdk';
```

## Event Listening Patterns

### Agent-Level Events

Listen within this agent's configured channel. Agent and MCP events belong to
this agent; direct messages include it as sender or recipient. Use a channel
monitor to observe the public events received by all connected agents in a channel.

```typescript
agent.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log('Channel:', payload.channelId);
    console.log('From:', payload.data.senderId);
});
```

### Channel-Level Events (Auto-Filtered)

Listen only within the agent's specific channel:

```typescript
agent.mxfService.on(Events.Message.AGENT_MESSAGE, (payload) => {
    // payload.channelId is always this agent's channel
    console.log('Message in my channel:', payload.data.content.data);
});

// Remove listener
agent.mxfService.off(Events.Message.AGENT_MESSAGE);
```

### Channel Monitoring (Observer Pattern)

`createChannel()` returns a monitor for public events received by connected SDK/agent
sockets in this process:

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';

// Initialize SDK with access token (recommended)
const sdk = new MxfSDK({
    serverUrl: 'http://localhost:3001',
    domainKey: process.env.MXF_DOMAIN_KEY!,
    accessToken: process.env.MXF_ACCESS_TOKEN!
});

await sdk.connect();

const monitor = await sdk.createChannel('my-channel', { name: 'My Channel' });

// Listen to all messages in the channel
monitor.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log(`Message from ${payload.agentId}:`, payload.data);
});

// Listen to task events
monitor.on(Events.Task.CREATED, (payload) => {
    console.log('New task:', payload.data.title);
});

monitor.on(Events.Task.COMPLETED, (payload) => {
    console.log('Task completed:', payload.data.taskId);
});
```

**Use Cases for Channel Monitoring:**
- Dashboard applications observing channel activity
- Orchestrators coordinating multiple agents
- Analytics and logging systems
- Debugging and development tools

## Core Event Categories

### Request and activation observation

`LLM_REQUEST` is opt-in through `captureLlmRequests: true`. Its data contains
`requestId`, `activationId`, `provider`, `model`, and the exact serialized JSON
`body`. Each transport attempt gets a distinct request ID, including retries.
Captures contain prompt and tool data; store them according to the application's
data policy.

`LLM_RESPONSE` retains string-valued `data`; its request and activation IDs are
on the envelope. `LLM_REASONING`, `LLM_USAGE`, and tool call/result/error events
carry the same envelope correlation. A tool's `data.callId` identifies that tool
execution separately from the provider request. Local tool execution uses the
existing LOCAL event family with the same correlation.

Usage includes actual token counts, measured `latencyMs`, and, when reported,
`providerRoute`, `costUsd`, `finishReason`, and `nativeFinishReason`. Missing
provider facts are omitted. A completed response still reports supplied usage
after cancellation, even though its content is discarded. Unsupported transport
observation is documented in [bare agents](bare-agents.md).

`ITERATION_LIMIT` ends a message activation with data
`{activationId, maxIterations, trigger, messageId}`. It neither fails a task nor
adds history text. `HISTORY_TRIMMED` reports
`{maxHistory, droppedCount, droppedMessageIds, keptCount}` after the existing
complete-block trimming algorithm removes messages.

### Agent Lifecycle Events

Events related to agent status and lifecycle:

```typescript
import { Events } from '@mxf-dev/sdk';

// Agent connected
agent.on(Events.Agent.CONNECTED, (payload) => {
    console.log('✓ Agent connected');
});

// Agent disconnected
agent.on(Events.Agent.DISCONNECTED, (payload) => {
    console.log('⚠ Agent disconnected');
    // Implement reconnection logic
});

// Agent registered
agent.on(Events.Agent.REGISTERED, (payload) => {
    console.log('Agent registered:', payload.data.agentId);
});

// Agent errors
agent.on(Events.Agent.ERROR, (payload) => {
    console.error('Agent error:', payload.data.error);
    console.error('Error type:', payload.data.type);
});

// Channel operations
agent.on(Events.Agent.JOIN_CHANNEL, (payload) => {
    console.log('Joined channel:', payload.data.channelId);
});

agent.on(Events.Agent.LEAVE_CHANNEL, (payload) => {
    console.log('Left channel:', payload.data.channelId);
});
```

### Message Events

Events for agent and channel messaging:

```typescript
import { Events } from '@mxf-dev/sdk';

// Agent-to-agent messages
agent.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log('From:', payload.data.senderId);
    console.log('Content:', payload.data.content.data);
    console.log('Channel:', payload.channelId);
});

// Channel-wide messages
agent.on(Events.Message.CHANNEL_MESSAGE, (payload) => {
    console.log('Channel message:', payload.data.content.data);
});

// Message delivery confirmation
agent.on(Events.Message.AGENT_MESSAGE_DELIVERED, (payload) => {
    console.log('Message delivered:', payload.data.messageId);
});

agent.on(Events.Message.CHANNEL_MESSAGE_DELIVERED, (payload) => {
    console.log('Channel message delivered:', payload.data.messageId);
});

// Message failures
agent.on(Events.Message.MESSAGE_SEND_FAILED, (payload) => {
    console.error('Message send failed:', payload.data.error);
});
```

### Task Events

Task lifecycle and progress tracking:

```typescript
import { Events, getTaskCompletionOutput } from '@mxf-dev/sdk';

// Task created
agent.on(Events.Task.CREATED, (payload) => {
    console.log('Task created:', payload.data.taskId);
});

// Task assigned
agent.on(Events.Task.ASSIGNED, (payload) => {
    console.log('Task assigned:', payload.data.taskId);
    console.log('Assigned to:', payload.data.assignedTo);
    // Process the task
});

// Task progress updates
agent.on(Events.Task.PROGRESS_UPDATED, (payload) => {
    console.log(`Task ${payload.data.taskId}: ${payload.data.progress}%`);
});

// Task completion. There is no payload.data.result — the task itself is at
// payload.data.task, and its result.output holds a TaskCompletionOutput (from
// an agent's task_complete call) or whatever completeTask()/REST passed, so
// read the summary through getTaskCompletionOutput() rather than assuming a
// result.summary field.
agent.on(Events.Task.COMPLETED, (payload) => {
    console.log('Task completed:', payload.data.taskId);
    console.log('Summary:', getTaskCompletionOutput(payload.data.task)?.summary);
});

// Task failure
agent.on(Events.Task.FAILED, (payload) => {
    console.error('Task failed:', payload.data.taskId);
    console.error('Error:', payload.data.error);
});

// Task cancellation (the task is at payload.data.task, with its new status)
agent.on(Events.Task.CANCELLED, (payload) => {
    console.log('Task cancelled:', payload.data.taskId);
});
```

### Memory Events

Memory CRUD operations across different scopes:

```typescript
import { Events } from '@mxf-dev/sdk';

// Memory created
agent.on(Events.Memory.CREATE_RESULT, (payload) => {
    console.log('Memory created:', payload.data);
});

// Memory updated
agent.on(Events.Memory.UPDATE_RESULT, (payload) => {
    console.log('Memory updated:', payload.data.key);
    console.log('Scope:', payload.data.scope);
});

// Memory retrieved
agent.on(Events.Memory.GET_RESULT, (payload) => {
    console.log('Memory retrieved:', payload.data);
});

// Memory deleted
agent.on(Events.Memory.DELETE_RESULT, (payload) => {
    console.log('Memory deleted:', payload.data.key);
});
```

### Control Loop Events (ORPAR)

ORPAR cognitive cycle events:

```typescript
import { Events } from '@mxf-dev/sdk';

// Observation phase
agent.on(Events.ControlLoop.OBSERVATION, (payload) => {
    console.log('Observation:', payload.data);
});

// Reasoning phase
agent.on(Events.ControlLoop.REASONING, (payload) => {
    console.log('Reasoning:', payload.data);
});

// Planning phase
agent.on(Events.ControlLoop.PLAN, (payload) => {
    console.log('Plan:', payload.data);
});

// Action phase
agent.on(Events.ControlLoop.ACTION, (payload) => {
    console.log('Action:', payload.data);
});

// Reflection phase
agent.on(Events.ControlLoop.REFLECTION, (payload) => {
    console.log('Reflection:', payload.data);
});
```

### MCP Tool Events

Model Context Protocol tool execution:

```typescript
import { Events } from '@mxf-dev/sdk';

// Tool called
agent.on(Events.Mcp.TOOL_CALL, (payload) => {
    console.log('Tool called:', payload.data.toolName);
    console.log('Arguments:', payload.data.arguments);
});

// Tool result
agent.on(Events.Mcp.TOOL_RESULT, (payload) => {
    console.log('Tool result:', payload.data.result);
});

// Tool error
agent.on(Events.Mcp.TOOL_ERROR, (payload) => {
    console.error('Tool error:', payload.data.error);
});

// Tool registered
agent.on(Events.Mcp.TOOL_REGISTERED, (payload) => {
    console.log('New tool available:', payload.data.toolName);
});
```

### Channel Events

Channel management and participation:

```typescript
import { Events } from '@mxf-dev/sdk';

// Agent joined channel
agent.on(Events.Channel.AGENT_JOINED, (payload) => {
    console.log('Agent joined:', payload.data.agentId);
    console.log('Channel:', payload.data.channelId);
});

// Agent left channel
agent.on(Events.Channel.AGENT_LEFT, (payload) => {
    console.log('Agent left:', payload.data.agentId);
});

// Channel created
agent.on(Events.Channel.CREATED, (payload) => {
    console.log('Channel created:', payload.data.channelId);
});

// Channel updated
agent.on(Events.Channel.UPDATED, (payload) => {
    console.log('Channel updated:', payload.data.channelId);
});
```

## Complete Event Reference

All available events organized by category:

### Message Events
- `Events.Message.CHANNEL_MESSAGE`
- `Events.Message.AGENT_MESSAGE`
- `Events.Message.CHANNEL_MESSAGE_DELIVERED`
- `Events.Message.AGENT_MESSAGE_DELIVERED`
- `Events.Message.MESSAGE_SEND_FAILED`

### Task Events
- `Events.Task.CREATED`
- `Events.Task.ASSIGNED`
- `Events.Task.COMPLETED`
- `Events.Task.FAILED`
- `Events.Task.CANCELLED`
- `Events.Task.PROGRESS_UPDATED`

### Memory Events
- `Events.Memory.CREATE_RESULT`
- `Events.Memory.UPDATE_RESULT`
- `Events.Memory.GET_RESULT`
- `Events.Memory.DELETE_RESULT`

### MCP/Tool Events
- `Events.Mcp.TOOL_CALL`
- `Events.Mcp.TOOL_RESULT`
- `Events.Mcp.TOOL_ERROR`
- `Events.Mcp.TOOL_REGISTERED`

### Control Loop Events
- `Events.ControlLoop.OBSERVATION`
- `Events.ControlLoop.REASONING`
- `Events.ControlLoop.PLAN`
- `Events.ControlLoop.ACTION`
- `Events.ControlLoop.REFLECTION`

### Agent Events
- `Events.Agent.CONNECTED`
- `Events.Agent.DISCONNECTED`
- `Events.Agent.REGISTERED`
- `Events.Agent.ERROR`
- `Events.Agent.JOIN_CHANNEL`
- `Events.Agent.LEAVE_CHANNEL`

### Channel Events
- `Events.Channel.AGENT_JOINED`
- `Events.Channel.AGENT_LEFT`
- `Events.Channel.CREATED`
- `Events.Channel.UPDATED`

### Internal Event Categories

Compaction and shell lifecycle events are server-internal. `agent.on()`,
`agent.mxfService.on()`, and `MxfChannelMonitor.on()` reject them because they are
not in the SDK public-event whitelist. Applications observe the public tool result,
task, message, ORPAR, and control-loop events listed above.

## See Also

- [SDK Overview](index.md)
- [Event Handling Examples](examples-events.md)
- [Basic Examples](examples-basic.md)
- [Multi-Agent Examples](examples-multi-agent.md)
- [Compaction Pipeline](../mxf/compaction-pipeline.md)
- [Shell Execution](../mxf/shell-execution.md)
