# Getting Started with MXF

This guide provides a comprehensive introduction to the Model Exchange Framework (MXF), covering installation, basic concepts, and building your first AI agent application.

## What is MXF?

The Model Exchange Framework (MXF) is a platform for building autonomous multi-agent AI systems. It provides:

- **Multi-Agent Collaboration**: Agents work together naturally through goal-oriented messaging
- **Real-Time Communication**: WebSocket-based instant messaging with Socket.IO
- **Hybrid Tool System**: 100+ built-in tools plus external MCP server integration
- **Semantic Search & Memory**: Meilisearch integration for efficient memory retrieval
- **Docker Deployment**: Docker Compose stack with full service orchestration
- **Intelligent Optimization**: MXP 2.0 provides token and bandwidth optimization
- **Enterprise Infrastructure**: MongoDB persistence, Meilisearch search, domain key authentication, comprehensive analytics
- **ORPAR Control Loop**: Structured cognitive cycle for intelligent decision-making
- **TensorFlow.js Integration**: On-device ML models for error prediction, anomaly detection, and more (opt-in)

> **SDK install**: the SDK is published to the npm registry — `bun add @mxf-dev/sdk` —
> and imported as `import { MxfSDK } from '@mxf-dev/sdk'`.
> See `/examples` for working patterns.

## Prerequisites

### Option A: Docker Deployment (Recommended)

- **Docker 24.0+** and **Docker Compose 2.0+** installed
- **OpenAI API Key** (for embeddings, required if using semantic search)
- **LLM Provider API Key(s)** (optional, for LLM-powered agents)
- Basic knowledge of Docker and TypeScript/JavaScript

### Option B: Local Development

- **Bun 1.1+** installed (primary runtime and package manager). Bun 1.4.1 or later is needed for hybrid post-quantum TLS key exchange (`X25519MLKEM768`) on outbound connections such as calls to LLM providers; older versions use classical key exchange.
- **MongoDB** running (local or cloud instance)
- **LLM Provider API Key(s)** (optional, for LLM-powered agents) - Choose from (mix and match):
  - [OpenRouter](https://openrouter.ai/) - Access to 200+ models
  - [OpenAI](https://platform.openai.com/) - GPT models
  - [Anthropic](https://console.anthropic.com/) - Claude models
  - [Google AI](https://ai.google.dev/) - Gemini models
  - [xAI](https://x.ai/) - Grok models
  - Azure OpenAI - Enterprise GPT
  - [Ollama](https://ollama.ai/) - Local models (no API key needed)
- Basic knowledge of TypeScript/JavaScript
- Familiarity with async/await patterns

## Installation

### Option A: Docker Deployment (Recommended)

**This deploys the MXF stack: Server + MongoDB + Meilisearch + Redis** (the dashboard is a separate package — `bunx @mxf-dev/dashboard`)

#### 1. Clone Repository

```bash
git clone https://github.com/BradA1878/model-exchange-framework
cd mxf
```

#### 2. Configure Environment

```bash
# Copy example environment file
cp .env.example .env

# Generate secure keys
openssl rand -base64 32  # Use for MEILISEARCH_MASTER_KEY
openssl rand -base64 64  # Use for JWT_SECRET
openssl rand -base64 32  # Use for AGENT_API_KEY
```

Edit `.env` with your configuration (required fields):

```env
# Security - REQUIRED
MEILISEARCH_MASTER_KEY=<your-generated-key>
JWT_SECRET=<your-generated-secret>
AGENT_API_KEY=<your-generated-api-key>
MONGODB_PASSWORD=<secure-password>
REDIS_PASSWORD=<secure-password>

# LLM Integration - REQUIRED for semantic search
OPENAI_API_KEY=sk-<your-openai-key>

# Optional: SystemLLM for ORPAR control loop
OPENROUTER_API_KEY=sk-or-v1-<your-openrouter-key>

# Meilisearch Configuration
ENABLE_MEILISEARCH=true
ENABLE_SEMANTIC_SEARCH=true
MEILISEARCH_HYBRID_RATIO=0.7
```

#### 3. Deploy Full Stack

```bash
# Build and start all services
bun run docker:up

# View logs
bun run docker:logs

# Check service health
bun run docker:health
```

#### 4. Access Services

- **MXF Server**: `http://localhost:3001`
- **Dashboard** (separate package, `bunx @mxf-dev/dashboard`): `http://localhost:4173`
- **Meilisearch**: `http://localhost:7700`
- **MongoDB**: `localhost:27017`
- **Redis**: `localhost:6379`

📖 **[Complete Docker Deployment Guide →](./deployment.md)**
📖 **[Meilisearch Integration Guide →](./meilisearch-integration.md)**

---

### Option B: Local Development

#### 1. Clone and Install

```bash
# Clone the repository
git clone https://github.com/BradA1878/model-exchange-framework
cd mxf

# Install Bun (fast package manager and runtime)
curl -fsSL https://bun.sh/install | bash

# Add Bun to your PATH (restart terminal or run this)
echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
# For bash users: echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc

# Install dependencies
bun install

# Build the project
bun run build
```

> **Note:** MXF uses Bun for both package management and server execution. Install dependencies with `bun install`.

#### 2. Configure Environment

```bash
# Copy example environment file
cp .env.example .env
```

Edit `.env` with your configuration:

```env
# Database
MONGODB_URI=mongodb://localhost:27017/mxf

# Server Authentication (REQUIRED)
JWT_SECRET=your_secure_random_jwt_secret
MXF_DOMAIN_KEY=generate_with_server_cli_below

# LLM Provider API Keys (Optional - choose your provider)
# OpenRouter - Access to 200+ models
# OPENROUTER_API_KEY=your-openrouter-key-here

# Anthropic - Claude models
# ANTHROPIC_API_KEY=your-anthropic-key-here

# OpenAI - GPT models
# OPENAI_API_KEY=your-openai-key-here

# Google AI - Gemini models
# GOOGLE_AI_API_KEY=your-google-ai-key-here

# xAI - Grok models
# XAI_API_KEY=your-xai-key-here

# Azure OpenAI - Enterprise GPT
# AZURE_OPENAI_API_KEY=your-azure-key-here
# AZURE_OPENAI_ENDPOINT=https://your-resource.openai.azure.com/
# AZURE_OPENAI_DEPLOYMENT_NAME=gpt-4-1-mini
# AZURE_OPENAI_API_VERSION=2024-04-01-preview
# AZURE_OPENAI_MODEL_NAME=gpt-4.1-mini
# Note: You can also configure Azure settings per-agent using providerOptions in agent config

# Ollama - Local models (no API key needed, just endpoint)
# OLLAMA_BASE_URL=http://localhost:11434

# SystemLLM Configuration (for ORPAR control loop, pattern learning, coordination)
# Master switch. SystemLLM is on unless this is exactly "false" - an unset variable means on.
SYSTEMLLM_ENABLED=true
# Provider for SystemLLM operations (openrouter, azure-openai, openai, anthropic, gemini, xai, ollama)
SYSTEMLLM_PROVIDER=openrouter
# Required whenever SystemLLM is on - there is no built-in model, and the server
# refuses to boot without it. Check your provider's current model list before choosing an id.
SYSTEMLLM_DEFAULT_MODEL=~anthropic/claude-sonnet-latest
# Optional per-operation overrides - each replaces the default model for one ORPAR
# operation (observation/reasoning/action/planning/reflection). A variable that is
# set but blank is a boot error.
# SYSTEMLLM_MODEL_OBSERVATION=
# SYSTEMLLM_MODEL_REASONING=
# SYSTEMLLM_MODEL_ACTION=
# SYSTEMLLM_MODEL_PLANNING=
# SYSTEMLLM_MODEL_REFLECTION=
# Complexity-based upgrades into the latest Claude aliases; off by default, opt in with true
# SYSTEMLLM_DYNAMIC_MODEL_SELECTION=true
# How SystemLLM treats agents: supportive (default), critical, or hostile (test mode)
# SYSTEMLLM_STANCE=supportive
# Server-wide ceiling on every channel's stance; unset means no ceiling
# SYSTEMLLM_STANCE_MAX=hostile
# Hard daily spend ceiling in USD; calls are refused once spend reaches it (default: 10)
SYSTEMLLM_DAILY_BUDGET_USD=10
# Fraction of the ceiling at which a warning is logged (default: 0.8)
SYSTEMLLM_BUDGET_WARN_AT=0.8

# MXP Protocol (Optional)
MXP_ENCRYPTION_KEY=generate_with_bun_run_mxp_generate_key
MXP_ENCRYPTION_ENABLED=true

# Server Configuration
MXF_PORT=3001
NODE_ENV=development
```

### 3. Generate Security Keys

```bash
# Generate domain key (REQUIRED for SDK authentication)
bun run server:cli -- domain-key:generate

# Generate MXP encryption key (Optional)
bun run mxp:generate-key

# Keys are automatically saved to your .env file
```

### 4. Create Server User & Access Token

**Quick Demo Setup (Recommended):**
```bash
# Automatically create demo user and generate a Personal Access Token (PAT)
bun run server:cli -- demo:setup

# This auto-adds to your .env:
# - MXF_DEMO_ACCESS_TOKEN=pat_xxx:secret  (RECOMMENDED for SDK auth)
```

> **Note:** The PAT is shown once during setup. Save it immediately!

**Or Create Custom User:**
```bash
# Create a user account with custom credentials
bun run server:cli -- user:create \
  --email your-email@example.com \
  --password your-password \
  --username your-username

# Then generate a PAT via the Dashboard (Settings > API Tokens)
# or use the REST API: POST /api/tokens
```

> **Note:** Username/password authentication is deprecated for SDK usage. Use Personal Access Tokens (PAT) instead. Username/password is only supported for dashboard login.

### 5. Start the Server

```bash
# Development mode with hot reload
bun run start:dev

# Production mode
bun run build
bun run start
```

The server will start on `http://localhost:3001`.

## Core Concepts

### Agents

Agents are autonomous AI entities that can:
- Communicate with other agents
- Execute tools and access resources
- Make decisions using LLM reasoning
- Store and retrieve memory
- Complete assigned tasks

### Channels

Channels are communication spaces where agents collaborate:
- Organize agents by project or purpose
- Share context and memory
- Enable group messaging
- Configure channel-specific settings

### Tools

Tools extend agent capabilities:
- **Built-in Tools**: 100+ tools for common operations (including 3 semantic search tools)
- **External MCP Servers**: Integrate custom tool providers
- **Tool Discovery**: Agents dynamically discover available tools
- **Tool Filtering**: Control which tools agents can access
- **Memory Search Tools**: Semantic search across conversations, actions, and patterns

📖 **[Complete Tool Reference →](./mxf/tool-reference.md)**

### Memory

Multi-scope memory system with semantic search:
- **Agent Memory**: Private to each agent
- **Channel Memory**: Shared within a channel
- **Relationship Memory**: Between two agents
- **Persistent Storage**: Backed by MongoDB
- **Semantic Search**: Meilisearch indexes all conversations for efficient retrieval
- **Extended History**: Search beyond the sliding window limit
- **Hybrid Search**: Configurable keyword + semantic search (default 70/30)

### Control Loop (ORPAR)

Structured cognitive cycle:
1. **Observation**: Gather environmental context
2. **Reasoning**: Analyze situation with LLM
3. **Planning**: Create comprehensive plans
4. **Action**: Execute planned actions
5. **Reflection**: Learn from outcomes

### Task DAG

Directed Acyclic Graph for defining complex task dependencies with automatic topological ordering and parallel execution of independent tasks. See [Task DAG & Knowledge Graph](./features/dag-knowledge-graph.md).

### Knowledge Graph

Entity-relationship modeling for structured knowledge with typed relationships, traversal queries, and optional TransE embeddings. See [Knowledge Graph Guide](./features/dag-knowledge-graph.md).

### Memory Strata

Three-layer memory architecture: episodic (event sequences), semantic (factual knowledge), and procedural (how-to patterns). Each ORPAR phase routes to specific strata.

### MULS (Memory Utility Learning System)

Q-value weighted memory retrieval where memories are ranked by learned utility scores. ORPAR phase-specific lambdas control retrieval weights, and task outcomes propagate retroactive rewards. See [MULS Guide](./mxf/memory-utility-learning.md).

## SDK Setup for Developers

### 1. Install the SDK (If Using as Package)

```bash
bun add @mxf-dev/sdk
```

**Note**: `@mxf-dev/sdk` pulls in `@mxf-dev/core` automatically. To build the SDK from source instead, see the [contributing guide](https://github.com/BradA1878/model-exchange-framework).

### 2. Set Up Your Environment

Create a `.env` file for your application:

```env
# Domain key provided by MXF server operator
MXF_DOMAIN_KEY=your-64-char-domain-key

# User Authentication - Choose ONE method:

# RECOMMENDED: Personal Access Token (PAT)
# Get from Dashboard Settings > API Tokens or `bun run server:cli -- demo:setup`
MXF_DEMO_ACCESS_TOKEN=pat_xxx:your-secret-here

# Or use JWT token (for pre-authenticated sessions)
# MXF_USER_TOKEN=your-jwt-token

# LLM Provider API Key (choose your provider)
OPENROUTER_API_KEY=your-openrouter-api-key
# or ANTHROPIC_API_KEY=your-anthropic-key
# or OPENAI_API_KEY=your-openai-key
# or GOOGLE_AI_API_KEY=your-google-key
# or XAI_API_KEY=your-xai-key
```

> **Note:** Username/password authentication is deprecated for SDK usage. Use Personal Access Tokens (PAT) instead.

### 3. Generate Channel and Keys

Use the SDK CLI to set up your workspace:

```bash
# Create a channel (using PAT authentication)
bun run mxf channel:create \
  --id getting-started \
  --name "Getting Started Channel" \
  --access-token $MXF_DEMO_ACCESS_TOKEN

# Generate agent keys
bun run mxf key:generate \
  --channel getting-started \
  --agents hello-agent,ai-assistant \
  --access-token $MXF_DEMO_ACCESS_TOKEN \
  --output credentials.json
```

The CLI will create a `credentials.json` file with your agent keys:
```json
{
  "channelId": "getting-started",
  "keys": {
    "hello-agent": {
      "keyId": "key-abc123",
      "secretKey": "secret-xyz789"
    },
    "ai-assistant": {
      "keyId": "key-def456",
      "secretKey": "secret-uvw012"
    }
  }
}
```

## Your First Agent

### Basic Agent Pattern

**IMPORTANT**: All agents must be created through `MxfSDK` - you cannot instantiate agents directly.

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';
import type { MxfAgent } from '@mxf-dev/sdk';

// 1. Initialize the SDK with domain key and Personal Access Token
const sdk = new MxfSDK({
    serverUrl: 'http://localhost:3001',
    domainKey: process.env.MXF_DOMAIN_KEY!,
    accessToken: process.env.MXF_DEMO_ACCESS_TOKEN!
});

// Connect the SDK
await sdk.connect();

// 2. Create agent through SDK (ONLY way to create agents)
const agent = await sdk.createAgent({
    agentId: 'hello-agent',
    name: 'Hello Agent',
    channelId: 'getting-started',
    keyId: 'key-abc123',
    secretKey: 'secret-xyz789',
    llmProvider: 'openrouter',  // Options: 'openrouter', 'anthropic', 'openai', 'gemini', 'xai', 'ollama'
    defaultModel: '~anthropic/claude-sonnet-latest',
    apiKey: process.env.OPENROUTER_API_KEY  // Use appropriate key for your provider
});

// 3. Connect the agent
await agent.connect();

// 4. Listen to events
agent.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log('Received:', payload.data.content.data);
    console.log('From:', payload.data.senderId);
});

// 5. Send messages
await agent.mxfService.sendMessage('Hello from my first agent!');
```

> **Note:** Model ids change often. The ids in these docs are a snapshot of what was
> available when they were written; providers add, rename, and retire models all the
> time. Check your provider's current list before relying on an id — for OpenRouter,
> <https://openrouter.ai/models>. For Claude on OpenRouter, `~anthropic/claude-opus-latest`,
> `~anthropic/claude-sonnet-latest`, and `~anthropic/claude-haiku-latest` resolve to the
> newest release in each family, so they are the ids to use unless you need a specific
> version. `~anthropic/claude-fable-latest` is the same kind of alias for the top-tier
> family; it is priced well above the others and nothing in MXF selects it by default.

### LLM-Powered Agent

Create an intelligent agent with full LLM capabilities:

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';

const sdk = new MxfSDK({
    serverUrl: 'http://localhost:3001',
    domainKey: process.env.MXF_DOMAIN_KEY!,
    accessToken: process.env.MXF_DEMO_ACCESS_TOKEN!
});

await sdk.connect();

// Create LLM-powered agent with all configuration options
const aiAgent = await sdk.createAgent({
    // Required fields
    agentId: 'ai-assistant',
    name: 'AI Assistant',
    channelId: 'getting-started',
    keyId: 'key-def456',
    secretKey: 'secret-uvw012',
    llmProvider: 'anthropic',  // Options: 'openrouter', 'anthropic', 'openai', 'gemini', 'xai', 'ollama'
    defaultModel: 'claude-3-5-sonnet-20241022',
    
    // Optional: Agent identity
    agentConfigPrompt: `You are a helpful AI assistant in the MXF framework.
    You can help users understand and use the framework effectively.
    Be concise, accurate, and friendly.`,
    description: 'Helpful AI assistant',
    capabilities: ['conversation', 'analysis', 'tool-use'],
    
    // Optional: LLM settings
    apiKey: process.env.ANTHROPIC_API_KEY,  // Use appropriate key for your provider
    temperature: 0.7,
    maxTokens: 100000,
    reasoning: { enabled: false },
    
    // Optional: MXP settings
    mxpEnabled: false,
    mxpPreferredFormat: 'auto',
    mxpForceEncryption: false
});

await aiAgent.connect();

// The agent will now automatically:
// - Respond to messages using its LLM
// - Discover and use available tools
// - Maintain conversation history
// - Participate in autonomous coordination
```

### Agent with Custom Tool Access

Control which tools your agent can access (principle of least privilege):

```typescript
const restrictedAgent = await sdk.createAgent({
    agentId: 'restricted-agent',
    name: 'Restricted Agent',
    channelId: 'getting-started',
    keyId: 'key-ghi789',
    secretKey: 'secret-rst345',
    llmProvider: 'openai',  // Options: 'openrouter', 'anthropic', 'openai', 'gemini', 'xai', 'ollama'
    defaultModel: 'gpt-4o',
    apiKey: process.env.OPENAI_API_KEY,  // Use appropriate key for your provider
    
    // Restrict to specific tools only
    allowedTools: [
        'messaging_send',        // Send messages
        'messaging_coordinate',  // Coordinate with others
        'tools_recommend',       // Discover relevant tools
        'channel_context_get',   // Access channel context
        'task_complete'          // Complete tasks
    ]
});

await restrictedAgent.connect();
```

## Building a Multi-Agent System

### Create Specialized Agents

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';

// Initialize SDK once for all agents
const sdk = new MxfSDK({
    serverUrl: 'http://localhost:3001',
    domainKey: process.env.MXF_DOMAIN_KEY!,
    accessToken: process.env.MXF_DEMO_ACCESS_TOKEN!
});

await sdk.connect();

// Project Manager Agent
const pmAgent = await sdk.createAgent({
    agentId: 'pm-sarah',
    name: 'Sarah (Project Manager)',
    channelId: 'dev-team',
    keyId: 'pm-key',
    secretKey: 'pm-secret',
    llmProvider: 'openrouter',
    defaultModel: '~anthropic/claude-sonnet-latest',
    apiKey: process.env.OPENROUTER_API_KEY,
    
    agentConfigPrompt: `You are Sarah, an experienced project manager.
    Your role is to coordinate team activities, track progress,
    and ensure project objectives are met.`,
    
    capabilities: ['coordination', 'workflow_management', 'task_assignment'],
    
    allowedTools: [
        'messaging_send',
        'messaging_coordinate',
        'messaging_broadcast',
        'task_create',
        'task_assign',
        'task_complete',
        'tools_recommend'
    ]
});

// Developer Agent
const devAgent = await sdk.createAgent({
    agentId: 'dev-alex',
    name: 'Alex (Senior Developer)',
    channelId: 'dev-team',
    keyId: 'dev-key',
    secretKey: 'dev-secret',
    llmProvider: 'openrouter',
    defaultModel: '~anthropic/claude-sonnet-latest',
    apiKey: process.env.OPENROUTER_API_KEY,
    
    agentConfigPrompt: `You are Alex, a senior software developer.
    You excel at system architecture, code review, and mentoring.
    You work collaboratively with the team.`,
    
    capabilities: ['development', 'architecture', 'code_review'],
    
    allowedTools: [
        'messaging_send',
        'filesystem_read',
        'filesystem_write',
        'shell_execute',
        'memory_store',
        'memory_retrieve',
        'task_complete'
    ]
});

// Connect all agents
await Promise.all([
    pmAgent.connect(),
    devAgent.connect()
]);

// Agents can now collaborate automatically!
```

### Autonomous Collaboration

Agents collaborate using goal-oriented task descriptions:

```typescript
// PM creates a task for the team
const taskId = await pmAgent.mxfService.createTask({
    title: 'Build User Authentication',
    description: `
        Team: Build a secure user authentication system.
        
        Alex: Design the architecture and implement the core auth logic.
        
        When complete, call task_complete with your results.
    `,
    assignedAgentIds: ['dev-alex'],
    priority: 'high',
    metadata: {
        deadline: '2025-12-31',
        completionAgent: 'dev-alex'
    }
});

// Alex automatically:
// 1. Receives the task via Events.Task.ASSIGNED
// 2. Plans the architecture using LLM reasoning
// 3. Implements the solution using allowed tools
// 4. Signals completion via task_complete tool
```

## Using the Dashboard

> ⚠️ **Note:** The Dashboard is currently in development. Some features may be incomplete.

MXF has a Vue 3 dashboard, published as its own package — run it against your
server with no clone or build:

```bash
# In a separate terminal
bunx @mxf-dev/dashboard --api-url http://localhost:3001
```

Access the dashboard at `http://localhost:4173`. It lives in its own repo:
[mxf-dev/dashboard](https://github.com/mxf-dev/dashboard).

### Dashboard Features

- **Channel Management**: Create and configure channels
- **Agent Monitoring**: View active agents and their status
- **Task Tracking**: Monitor task assignments and completion
- **Analytics**: View system performance metrics
- **Memory Management**: Browse and manage agent memory
- **Configuration**: Manage feature toggles and settings

## Configuration

### Event Listening

The SDK provides two ways to listen to events:

#### Agent-Level Events (Multi-Channel)

Listen to events across all channels the agent participates in:

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';

const sdk = new MxfSDK({ /* ... */ });
await sdk.connect();
const agent = await sdk.createAgent({ /* ... */ });
await agent.connect();

// Listen to messages from all channels
agent.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log('Message from:', payload.data.senderId);
    console.log('Channel:', payload.channelId);
    console.log('Content:', payload.data.content.data);
});

// Listen to task assignments
agent.on(Events.Task.ASSIGNED, (payload) => {
    console.log('New task:', payload.data.taskId);
});

// Listen to tool results
agent.on(Events.Mcp.TOOL_RESULT, (payload) => {
    console.log('Tool:', payload.data.toolName);
    console.log('Result:', payload.data.result);
});

// Method chaining supported
agent
    .on(Events.Message.AGENT_MESSAGE, handleMessage)
    .on(Events.Task.COMPLETED, handleTaskComplete)
    .on(Events.Agent.ERROR, handleError);
```

#### Channel-Level Events (Agent-Specific)

Listen to events specific to this agent's operations in its channel:

```typescript
// Events for this agent's channel activities
agent.mxfService.on(Events.Message.AGENT_MESSAGE, (payload) => {
    // Events related to this agent's channel operations
    console.log('Message in my channel:', payload.data.content.data);
});

agent.mxfService.on(Events.Channel.AGENT_JOINED, (payload) => {
    console.log('Agent joined:', payload.data.agentId);
});

// Remove event listener
agent.mxfService.off(Events.Message.AGENT_MESSAGE);
```

#### Channel Monitor (All Channel Events)

Monitor ALL public events from ALL agents in a channel (useful for orchestration and monitoring):

```typescript
// Create a channel monitor to observe all channel activity
const monitor = await sdk.createChannel('my-channel', { name: 'My Channel' });

// Listen to all messages from all agents in the channel
monitor.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log(`Message from ${payload.agentId}:`, payload.data);
});

// Monitor all channel events
monitor.on(Events.Channel.AGENT_JOINED, (payload) => {
    console.log('Agent joined channel:', payload.data.agentId);
});

monitor.on(Events.Task.COMPLETED, (payload) => {
    console.log('Task completed:', payload.data.taskId);
});
```

### MXP 2.0 Configuration

Enable token and bandwidth optimization:

```typescript
import { MxpConfigManager, SecurityLevel } from '@mxf-dev/core/mxp/MxpConfigManager';

const mxpManager = MxpConfigManager.getInstance();

// Configure channel with optimization
mxpManager.createChannelConfig('my-channel', {
    enableTokenOptimization: true,
    enableBandwidthOptimization: true,
    securityLevel: SecurityLevel.ENHANCED,
    
    tokenStrategies: {
        contextCompression: true,
        promptOptimization: true,
        conversationSummarization: true,
        templateMatching: true,
        entityDeduplication: false,
        toolSchemaReduction: false
    }
});

// Configure agent-specific overrides
mxpManager.setAgentConfig('special-agent', {
    scope: {
        agentId: 'special-agent',
        inheritFromChannel: true,
        overrideSettings: true
    },
    modules: {
        tokenOptimization: {
            enabled: false  // Disable for this agent
        }
    }
});
```

## Common Patterns

### Task Assignment

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';

const sdk = new MxfSDK({ /* ... */ });
await sdk.connect();
const agent = await sdk.createAgent({ /* ... */ });
await agent.connect();

// Create and assign a task
const taskId = await agent.mxfService.createTask({
    title: 'Analyze Sales Data',
    description: 'Analyze Q4 sales data and provide insights',
    assignedAgentIds: ['data-analyst'],
    priority: 'high',
    metadata: {
        deadline: '2025-12-31',
        department: 'analytics'
    }
});

// Monitor task completion
agent.on(Events.Task.COMPLETED, (payload) => {
    console.log('Task completed:', payload.data.taskId);
    console.log('Result:', payload.data.result);
});

agent.on(Events.Task.PROGRESS_UPDATED, (payload) => {
    console.log('Progress:', payload.data.progress);
});
```

### Memory Management

```typescript
// Canonical channel memory resolves to the persisted document.
await agent.mxfService.updateSharedMemory({
    notes: { projectName: 'User Auth System' },
    sharedState: { phase: 'development' }
});
const projectContext = await agent.mxfService.getSharedMemory();

// Agent-private key/value memory uses explicitly authorized MCP tools.
await agent.executeTool('agent_memory_write', {
    key: 'preferences',
    value: { theme: 'dark', language: 'en' },
    memorySection: 'notes'
});
const preferences = await agent.executeTool('agent_memory_read', {
    key: 'preferences',
    memorySection: 'notes'
});
```

### Tool Discovery

```typescript
// Agents automatically discover and use tools via LLM reasoning
// To see available tools in logs, check tool_recommend events

agent.on(Events.Mcp.TOOL_CALL, (payload) => {
    console.log('Tool called:', payload.data.toolName);
    console.log('Arguments:', payload.data.arguments);
});

agent.on(Events.Mcp.TOOL_RESULT, (payload) => {
    console.log('Tool result:', payload.data.result);
});

// allowedTools can only narrow the authenticated key grant. Omitted means the
// curated core set; [] means no tools.
```

### Error Handling

```typescript
// Handle agent errors
agent.on(Events.Agent.ERROR, (payload) => {
    console.error('Agent error:', payload.data.error);
});

// Handle message send failures
agent.on(Events.Message.MESSAGE_SEND_FAILED, (payload) => {
    console.error('Failed to send message:', payload.data.error);
    // Retry logic here
});

// Handle tool errors
agent.on(Events.Mcp.TOOL_ERROR, (payload) => {
    console.error('Tool error:', payload.data.toolName, payload.data.error);
});
```

## Running Example Demos

MXF includes 20 example demos. Start the server first (`bun run start:dev`), then run demos in another terminal:

### First Contact Demo

6 AI agents in a first contact scenario:

```bash
bun run demo:first-contact
```

### Interview Scheduling Demo

Agents coordinate to schedule interviews:

```bash
bun run demo:interview
```

### More Demos

```bash
# Strategy & Collaboration
bun run demo:fog-of-war          # Strategy game with 8 agents

# Memory & Learning
bun run demo:orpar-memory        # ORPAR-Memory integration
bun run demo:muls                # Memory Utility Learning System
bun run demo:nested-learning     # Nested learning
bun run demo:memory-strata       # Memory strata

# Advanced Features
bun run demo:dag                 # Task DAG workflows
bun run demo:kg                  # Knowledge Graph operations
bun run demo:tensorflow          # TensorFlow.js (requires TENSORFLOW_ENABLED=true)
bun run demo:code-execution      # Sandboxed code execution
bun run demo:workflow-patterns   # Workflow patterns
bun run demo:lsp-code-intelligence  # LSP integration
bun run demo:p2p-task-negotiation   # P2P task negotiation

# Optimization
bun run demo:toon-optimization   # TOON encoding
bun run demo:prompt-compaction   # Prompt auto-compaction
bun run demo:inference-params    # Dynamic inference parameters
bun run demo:mcp-prompts         # MCP prompts

# SDK Patterns
bun run demo:external-mcp        # External MCP server registration
bun run demo:channel-mcp         # Channel-scoped MCP registration
```

## Next Steps

Now that you have the basics, explore:

1. **[SDK Documentation](./sdk/index.md)** - Comprehensive SDK reference
2. **[API Documentation](./api/index.md)** - REST and WebSocket APIs
3. **[MXP 2.0 Guide](./mxf/mxp-protocol.md)** - Enable optimization
4. **[Architecture Overview](./mxf/index.md)** - System architecture
5. **[Configuration Manager](./sdk/config-manager.md)** - Feature toggles and settings
6. **[SDK Managers](./sdk/managers.md)** - Memory, MCP, Prompt, Task managers
7. **[SDK Handlers](./sdk/handlers.md)** - Control loop, tools, messaging

## Common Issues

### Connection Errors

```bash
# Check MongoDB is running
mongosh

# Check server is running
curl http://localhost:3001/api/health
```

### Authentication Errors

```bash
# Verify API key in .env
echo $AGENT_API_KEY

# Check agent key configuration
# Keys should be consistent between agent and server
```

### Tool Execution Errors

```typescript
// Enable framework logging for debugging
import { enableClientLogging } from '@mxf-dev/core/utils/Logger';
enableClientLogging('debug');

// Create agent with debug logging
const agent = await sdk.createAgent({
    agentId: 'debug-agent',
    name: 'Debug Agent',
    channelId: 'main',
    keyId: 'key-123',
    secretKey: 'secret-456',
    logLevel: 'debug'
});

// Check tool availability
const tools = await agent.listTools();
console.log('Available tools:', tools.map(t => t.name));
```

> 📖 **See [Debug Mode & Logging](./troubleshooting.md#debug-mode--logging)** for comprehensive logging configuration including server/client logging, log levels, and best practices.

### LLM Errors

```bash
# Verify your LLM provider API key is set
echo $OPENROUTER_API_KEY    # or
echo $ANTHROPIC_API_KEY     # or
echo $OPENAI_API_KEY        # or
echo $GOOGLE_AI_API_KEY     # or
echo $XAI_API_KEY

# Check API key is valid at your provider's website
```

## Best Practices

### SDK Usage

1. **Single SDK Instance**: Create one `MxfSDK` instance per application, reuse for all agents
2. **Proper Imports**: Only import from `@mxf-dev/sdk`, never from internal paths
3. **Type Safety**: Use TypeScript types: `import type { MxfAgent } from '@mxf-dev/sdk'`
4. **Agent Creation**: Always create agents via `sdk.createAgent()`, never directly
5. **Connection Management**: Connect SDK once, then create and connect individual agents

### Agent Design

1. **Clear Identity**: Provide descriptive `agentConfigPrompt` defining role and responsibilities
2. **Tool Filtering**: Use `allowedTools` for security (principle of least privilege)
3. **Event Handling**: Use `agent.on()` for agent-specific events and the monitor returned by `sdk.createChannel()` for a channel-filtered view
4. **Error Handling**: Listen to `Events.Agent.ERROR` and implement reconnection logic
5. **Memory Management**: Use appropriate scopes (agent vs channel memory)
6. **Dynamic Templates**: System prompts support 17 dynamic templates (date/time, context, config) that update on every API request

> **💡 Tip**: Use templates like `{{DATE_TIME}}`, `{{ACTIVE_AGENTS_COUNT}}`, and `{{LLM_PROVIDER}}` in your system prompts to give agents real-time environmental awareness. See [Dynamic Template System](./sdk/system-prompt-example.md#dynamic-template-system) for complete list.

### Multi-Agent Systems

1. **Goal-Oriented Tasks**: Use clear task descriptions with completion criteria
2. **Autonomous Coordination**: Let agents use LLM reasoning to make decisions
3. **Task-Based Triggering**: Use `createTask()` to activate agent workflows
4. **Completion Signals**: Agents use `task_complete` tool to signal completion
5. **Event Monitoring**: Listen to task events for workflow orchestration

### Performance

1. **Enable MXP 2.0**: Configure token and bandwidth optimization when needed
2. **Tool Filtering**: Reduce context size with `allowedTools` array
3. **Channel Monitoring**: Use the `MxfChannelMonitor` returned by `sdk.createChannel()` to filter channel events received by this process
4. **Connection Reuse**: Connect SDK once, create multiple agents from same instance
5. **Efficient Prompts**: Keep `agentConfigPrompt` concise but informative

### Security

1. **Domain Key**: Keep `MXF_DOMAIN_KEY` secure, never commit to version control
2. **User Credentials**: Use Personal Access Tokens (PAT) stored in environment variables
3. **Agent Keys**: Store keys in separate credentials file (e.g., `credentials.json`)
4. **Tool Access Control**: Restrict tools via `allowedTools` based on agent role
5. **MXP Encryption**: Enable for sensitive communications in production

## Support & Resources

- **Documentation**: [Full documentation](./index.md)
- **GitHub Issues**: [Report bugs](https://github.com/BradA1878/model-exchange-framework/issues)
- **Examples**: Check `/examples` directory

## Quick Reference

### Common Commands

```bash
# Server
bun run start:dev        # Development server
bun run build           # Build for production
bun run start           # Production server

# Dashboard (separate package)
bunx @mxf-dev/dashboard --api-url http://localhost:3001

# Demos (20 available — see Running Example Demos section above)
bun run demo:first-contact
bun run demo:fog-of-war
bun run demo:interview
bun run demo:dag
bun run demo:kg
bun run demo:tensorflow
```

### Environment Variables

**Server Operator (.env on server):**
```env
# Required
MONGODB_URI              # MongoDB connection string
JWT_SECRET              # JWT secret for auth
MXF_DOMAIN_KEY          # Domain key for SDK authentication (REQUIRED)

# Optional - LLM Provider API Keys
OPENROUTER_API_KEY      # LLM provider API keys (choose your provider)
ANTHROPIC_API_KEY       # or Anthropic
OPENAI_API_KEY          # or OpenAI
GOOGLE_AI_API_KEY       # or Google AI
XAI_API_KEY             # or xAI
AZURE_OPENAI_API_KEY    # or Azure OpenAI
AZURE_OPENAI_ENDPOINT   # Azure endpoint (if using Azure)
OLLAMA_BASE_URL         # or Ollama (local)

# Optional - SystemLLM Configuration
SYSTEMLLM_ENABLED              # Enable/disable SystemLLM (default: true - unset means on, only "false" turns it off)
SYSTEMLLM_PROVIDER             # Provider for SystemLLM (default: openrouter)
SYSTEMLLM_DEFAULT_MODEL        # Model for SystemLLM - REQUIRED when SystemLLM is on, no built-in default
SYSTEMLLM_MODEL_OBSERVATION    # Per-operation override for the observation phase (optional)
SYSTEMLLM_MODEL_REASONING      # Per-operation override for the reasoning phase (optional)
SYSTEMLLM_MODEL_ACTION         # Per-operation override for the action phase (optional)
SYSTEMLLM_MODEL_PLANNING       # Per-operation override for the planning phase (optional)
SYSTEMLLM_MODEL_REFLECTION     # Per-operation override for the reflection phase (optional)
SYSTEMLLM_DYNAMIC_MODEL_SELECTION  # Complexity-based upgrades into the latest Claude aliases (default: false)
SYSTEMLLM_STANCE               # How SystemLLM treats agents: supportive (default), critical, or hostile (test mode)
SYSTEMLLM_STANCE_MAX           # Ceiling on every channel's stance: supportive, critical, or hostile (default: hostile, no ceiling)
SYSTEMLLM_DAILY_BUDGET_USD     # Daily spend ceiling in USD; calls refused past it (default: 10)
SYSTEMLLM_BUDGET_WARN_AT       # Fraction of the ceiling that triggers a warning (default: 0.8)

# Optional - Other
MXP_ENCRYPTION_KEY      # MXP encryption key
MXF_PORT                # Server port (default: 3001)
NODE_ENV                # Environment (development/production)
```

**SDK Developer (.env for SDK app):**
```env
# Required (from server operator)
MXF_DOMAIN_KEY          # Domain key provided by server operator

# Required (user credentials - choose one)
MXF_DEMO_ACCESS_TOKEN   # Personal Access Token (RECOMMENDED)
# OR
MXF_USER_TOKEN          # JWT token from login

# Required (LLM provider - choose one or more)
OPENROUTER_API_KEY      # OpenRouter API key
ANTHROPIC_API_KEY       # or Anthropic API key
OPENAI_API_KEY          # or OpenAI API key
GOOGLE_AI_API_KEY       # or Google AI API key
XAI_API_KEY             # or xAI API key
OLLAMA_BASE_URL         # or Ollama endpoint

# Optional (agent keys from SDK CLI)
# These are usually loaded from credentials.json instead
```

### Key Imports

```typescript
// SDK (ONLY entry point)
import { MxfSDK } from '@mxf-dev/sdk';

// Events for listening
import { Events } from '@mxf-dev/sdk';

// Types (for type annotations)
import type { MxfAgent } from '@mxf-dev/sdk';
import type { AgentCreationConfig, TaskConfig } from '@mxf-dev/sdk';
import type { PublicEventName } from '@mxf-dev/sdk';

// MXP 2.0 Configuration
import { MxpConfigManager, SecurityLevel } from '@mxf-dev/sdk';

// LLM Provider Types
import { LlmProviderType } from '@mxf-dev/sdk';

// Connection Status
import { ConnectionStatus } from '@mxf-dev/sdk';
```

---

**Ready to build intelligent multi-agent systems? Start with the examples above and explore the comprehensive documentation!**
