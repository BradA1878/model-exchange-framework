# Core Interfaces

This document provides comprehensive type definitions and interfaces for the MXF SDK.

> **Note**: This is a lower-level reference document. For practical usage, see:
> - [SDK Overview](index.md) - Modern MxfSDK usage patterns
> - [Authentication](authentication.md) - Setup and authentication
> - [Code Examples](examples-basic.md) - Practical examples
>
> **All agents must be created via `MxfSDK.createAgent()`** - direct instantiation of MxfClient/MxfAgent is not supported.

## Core Agent Interfaces

### AgentCreationConfig (SDK Usage)

This is the interface used when creating agents via `MxfSDK.createAgent()`:

```typescript
// Agent creation via SDK - simplified interface
export interface AgentCreationConfig {
    // Required fields
    agentId: string;                         // Unique agent identifier
    name: string;                            // Agent display name (REQUIRED)
    channelId: string;                       // Channel to join
    keyId: string;                           // Authentication key ID
    secretKey: string;                       // Authentication secret
    llmProvider: LlmProviderType;           // e.g., 'openrouter', 'anthropic', 'openai'
    defaultModel: string;                    // e.g., '~anthropic/claude-sonnet-latest'

    // Optional: Agent identity
    agentConfigPrompt?: string;              // Agent's identity/role prompt
    description?: string;                    // Agent description
    capabilities?: string[];                 // Agent capabilities
    metadata?: Record<string, any>;          // Custom metadata

    // Optional: LLM settings
    apiKey?: string;                         // LLM provider API key
    temperature?: number;                    // LLM temperature (default: 0.7)
    maxTokens?: number;                      // Max tokens per response
    reasoning?: LlmReasoningConfig;          // Extended thinking config
    providerOptions?: Record<string, unknown>; // Provider-native request fields
    captureLlmRequests?: boolean;            // Emit exact serialized request bodies (default: false)

    // Optional: Tool access control
    allowedTools?: string[];                 // Restrict to specific tools only
    circuitBreakerExemptTools?: string[];   // Tools exempt from loop detection
    circuitBreakerEnabled?: boolean;        // Track and block repeated calls (default: true)

    // Optional: Behavioral settings
    useMessageAggregate?: boolean;           // Enable message aggregation
    promptMode?: 'framework' | 'bare';        // Prompt assembly (default: framework)
    activation?: 'task' | 'message';          // Turn admission (default: task)
    maxIterations?: number;                  // Max LLM iterations per task (default: 10)
    disableTaskHandling?: boolean;           // Disable automatic task handling
    backfillSearchIndexOnLoad?: boolean;     // Send persisted history to the search index at connect (default: true)

    // Optional: MXP settings
    mxpEnabled?: boolean;                    // Enable MXP protocol
    mxpPreferredFormat?: 'auto' | 'mxp' | 'natural-language';
    mxpForceEncryption?: boolean;            // Force encryption
}

// LLM Provider types
export type LlmProviderType =
    | 'openrouter'
    | 'anthropic'
    | 'openai'
    | 'azure-openai'
    | 'google'
    | 'xai'
    | 'ollama';

// Extended thinking configuration
export interface LlmReasoningConfig {
    enabled?: boolean;                       // true: request reasoning, false: explicit off-switch, undefined: provider default
    effort?: 'low' | 'medium' | 'high';     // OpenAI style: effort level
    maxTokens?: number;                      // Anthropic style: token allocation
    exclude?: boolean;                       // Exclude reasoning from response
}

// MXP Format options
export type MxpFormat = 'auto' | 'mxp' | 'natural-language';

// Agent information
export interface Agent {
    _id: string;
    agentId: string;
    name: string;
    description?: string;
    role?: string;
    model?: string;
    status: AgentStatus;
    capabilities: string[];
    channelMemberships: string[];
    keyId?: string;
    isActive: boolean;
    lastActive?: Date;
    createdAt: Date;
    updatedAt: Date;
    owner: string;
    metadata?: Record<string, any>;
    mxpConfig?: MxpAgentConfig;
}

// Agent status
export type AgentStatus = 'online' | 'offline' | 'busy' | 'away';
```

## MXP Protocol Interfaces

See [bare prompts and message activation](bare-agents.md) for validation rules,
request capture support, turn ownership, and event correlation.

```typescript
// MXP Message structure
export interface MxpMessage {
    version: '1.0';
    type: MxpMessageType;
    encrypted: boolean;
    payload: MxpPayload | EncryptedPayload;
    
    // Message metadata
    messageId: string;
    timestamp: number;
    senderId: string;
    receiverId?: string;
    channelId?: string;
    
    // Protocol negotiation
    capabilities?: string[];
    fallbackFormat?: 'natural-language' | 'json';
}

// Message types
export type MxpMessageType = 
    | 'operation' 
    | 'reasoning' 
    | 'coordination' 
    | 'task' 
    | 'response';

// MXP Payload for unencrypted messages
export interface MxpPayload {
    op: string;              // Operation identifier
    args?: any[];            // Operation arguments
    context?: any;           // Additional context
    reasoning?: string;      // Optional natural language reasoning
    metadata?: {
        priority: number;
        ttl?: number;
        correlationId?: string;
    };
}

// Encrypted payload structure
export interface EncryptedPayload {
    algorithm: 'aes-256-gcm';
    data: string;            // Base64 encrypted payload
    iv: string;              // Initialization vector
    authTag: string;         // Authentication tag
}

// MXP Configuration for agents
export interface MxpAgentConfig {
    enabled: boolean;
    preferredFormat: MxpFormat;
    forceEncryption: boolean;
}

// MXP Statistics
export interface MxpStatistics {
    totalMessages: number;
    naturalLanguageMessages: number;
    mxpMessages: number;
    mxpPercentage: string;
    messagesConverted: number;
    messagesEncrypted: number;
    messagesDecrypted: number;
    encryptionRate: string;
    conversionFailures: number;
    encryptionFailures: number;
    uptime: number;
}
```

## Channel Interfaces

```typescript
// Channel configuration
export interface ChannelConfig {
    id?: string;
    name: string;
    description?: string;
    type?: ChannelType;
    metadata?: Record<string, any>;
    settings?: ChannelSettings;
}

// Channel types (Note: All types require key authentication)
export type ChannelType = 'hidden' | 'discoverable' | 'team' | 'broadcast';

// Channel settings
export interface ChannelSettings {
    maxMembers?: number;
    allowAnonymous?: boolean;
    recordMessages?: boolean;
    retention?: {
        days: number;
        maxMessages?: number;
    };
}

// Channel representation
export interface Channel {
    _id: string;
    channelId: string;
    name: string;
    description?: string;
    type: ChannelType;
    createdBy: string;
    members: ChannelMember[];
    settings: ChannelSettings;
    metadata?: Record<string, any>;
    createdAt: Date;
    updatedAt: Date;
}

// Channel member
export interface ChannelMember {
    agentId: string;
    role: 'admin' | 'member' | 'observer';
    joinedAt: Date;
}
```

## Task Interfaces

```typescript
// Task creation
export interface TaskConfig {
    title: string;
    description: string;
    channelId?: string;
    priority?: TaskPriority;
    assigneeId?: string;
    agents?: string[];
    completionAgent?: string;
    metadata?: Record<string, any>;
}

// Task priority levels
export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

// Task status
export type TaskStatus = 
    | 'pending' 
    | 'assigned' 
    | 'in_progress' 
    | 'completed' 
    | 'failed' 
    | 'cancelled';

// Task representation
export interface Task {
    _id: string;
    taskId: string;
    channelId: string;
    title: string;
    description: string;
    status: TaskStatus;
    priority: TaskPriority;
    assigneeId?: string;
    assignerId: string;
    agents?: string[];
    completionAgent?: string;
    result?: any;
    error?: string;
    createdAt: Date;
    updatedAt: Date;
    completedAt?: Date;
    metadata?: Record<string, any>;
}

// Task assignment
export interface TaskAssignment {
    taskId: string;
    agentId: string;
    confidence?: number;
    reasoning?: string;
    capabilities?: string[];
}
```

## Memory Interfaces

```typescript
import {
    MemoryPersistenceLevel,
    MemoryScope
} from '@mxf-dev/sdk';
import type {
    ChannelMemoryUpdate,
    IAgentMemory,
    IChannelMemory,
    IRelationshipMemory,
    MemoryData
} from '@mxf-dev/sdk';

const scopes = [
    MemoryScope.AGENT,
    MemoryScope.CHANNEL,
    MemoryScope.RELATIONSHIP
];

const update: ChannelMemoryUpdate = {
    sharedState: { status: 'ready' }
};

declare const memory: MemoryData;
const createdAt: Date = memory.createdAt;
const persistence: MemoryPersistenceLevel = memory.persistenceLevel;

// Scope-specific documents expose their owning identities and data fields.
declare const agentMemory: IAgentMemory;
declare const channelMemory: IChannelMemory;
declare const relationshipMemory: IRelationshipMemory;
void [scopes, update, createdAt, persistence, agentMemory, channelMemory, relationshipMemory];
```

These are document contracts, not a generic `MemoryEntry` key/value API. Use
`agent.mxfService` for canonical channel documents and the authorized memory tools
for agent/channel key/value operations.

## Tool Interfaces

```typescript
// Tool definition
export interface Tool {
    name: string;
    description: string;
    category: ToolCategory;
    inputSchema: any;  // JSON Schema
    outputSchema?: any;
    handler?: (args: any) => Promise<any>;
    isExternal?: boolean;
    serverName?: string;
}

// Tool categories
export type ToolCategory = 
    | 'communication'
    | 'control-loop'
    | 'task-management'
    | 'memory'
    | 'infrastructure'
    | 'meta-tools'
    | 'external';

// Tool execution request
export interface ToolExecutionRequest {
    toolName: string;
    args: any;
    context?: {
        agentId?: string;
        channelId?: string;
        conversationId?: string;
    };
    options?: {
        timeout?: number;
        retries?: number;
    };
}

// Tool execution result
export interface ToolExecutionResult {
    success: boolean;
    result?: any;
    error?: string;
    executionTime: number;
    toolName: string;
    category: ToolCategory;
}
```

## Message Interfaces

```typescript
// Message sending options
export interface MessageOptions {
    receiverId?: string;
    channelId?: string;
    content: any;
    messageType?: string;
    metadata?: Record<string, any>;
    
    // MXP options
    enableMxp?: boolean;
    preferredFormat?: MxpFormat;
    forceEncryption?: boolean;
}

// Message structure
export interface Message {
    messageId: string;
    senderId: string;
    receiverId?: string;
    channelId?: string;
    content: any;
    messageType: string;
    timestamp: Date;
    metadata?: Record<string, any>;
    mxpFormat?: boolean;
    encrypted?: boolean;
}
```

## Event Interfaces

```typescript
// Event types
export type EventType = 
    | 'agent:connected'
    | 'agent:disconnected'
    | 'agent:status:change'
    | 'channel:created'
    | 'channel:agent:joined'
    | 'channel:agent:left'
    | 'message:channel'
    | 'message:agent'
    | 'task:assigned'
    | 'task:completed'
    | 'task:failed'
    | 'task:cancelled'
    | 'tool:executed'
    | 'mxp:message:converted'
    | 'mxp:message:encrypted'
    | 'error';

// Event payload
export interface EventPayload<T = any> {
    type: EventType;
    timestamp: Date;
    agentId?: string;
    channelId?: string;
    data: T;
}

// Event subscription
export interface EventSubscription {
    event: EventType | EventType[];
    handler: (payload: EventPayload) => void;
    filter?: {
        agentId?: string;
        channelId?: string;
    };
}
```

## Control Loop Interfaces

```typescript
// Control loop configuration
export interface ControlLoopConfig {
    objective: string;
    context?: any;
    maxIterations?: number;
    timeout?: number;
    phases?: ControlLoopPhase[];
}

// Control loop phases
export type ControlLoopPhase = 
    | 'observation'
    | 'reasoning'
    | 'action'
    | 'planning'
    | 'reflection';

// Control loop state
export interface ControlLoopState {
    loopId: string;
    objective: string;
    currentPhase: ControlLoopPhase;
    iteration: number;
    status: 'running' | 'completed' | 'failed' | 'paused';
    observations: any[];
    reasoning: any[];
    actions: any[];
    plans: any[];
    reflections: any[];
    startedAt: Date;
    completedAt?: Date;
}
```

## Authentication Interfaces

```typescript
// Authentication options
export interface AuthOptions {
    apiKey?: string;
    jwt?: string;
    refreshToken?: string;
}

// Authentication result
export interface AuthResult {
    authenticated: boolean;
    agentId?: string;
    permissions?: string[];
    expiresAt?: Date;
}

// API Key
export interface ApiKey {
    keyId: string;
    secretKey?: string;  // Only returned on creation
    agentId: string;
    channelId?: string;
    name?: string;
    permissions: string[];
    isActive: boolean;
    createdAt: Date;
    expiresAt?: Date;
    lastUsed?: Date;
}
```

## Error Interfaces

```typescript
// MXF Error
export interface MxfError {
    code: string;
    message: string;
    details?: any;
    statusCode?: number;
    timestamp: Date;
    requestId?: string;
}

// Error codes
export enum ErrorCode {
    // Authentication errors
    AUTH_INVALID_KEY = 'AUTH_INVALID_KEY',
    AUTH_EXPIRED = 'AUTH_EXPIRED',
    AUTH_MISSING = 'AUTH_MISSING',
    
    // Validation errors
    VALIDATION_FAILED = 'VALIDATION_FAILED',
    INVALID_FORMAT = 'INVALID_FORMAT',
    MISSING_REQUIRED = 'MISSING_REQUIRED',
    
    // Resource errors
    NOT_FOUND = 'NOT_FOUND',
    ALREADY_EXISTS = 'ALREADY_EXISTS',
    QUOTA_EXCEEDED = 'QUOTA_EXCEEDED',
    
    // Operation errors
    OPERATION_FAILED = 'OPERATION_FAILED',
    TIMEOUT = 'TIMEOUT',
    RATE_LIMITED = 'RATE_LIMITED',
    
    // MXP errors
    MXP_CONVERSION_FAILED = 'MXP_CONVERSION_FAILED',
    MXP_ENCRYPTION_FAILED = 'MXP_ENCRYPTION_FAILED',
    MXP_DECRYPTION_FAILED = 'MXP_DECRYPTION_FAILED',
    
    // Network errors
    CONNECTION_FAILED = 'CONNECTION_FAILED',
    NETWORK_ERROR = 'NETWORK_ERROR',
    SERVER_ERROR = 'SERVER_ERROR'
}
```

## SDK Configuration

### MxfSDKConfig

Configuration for initializing the SDK:

```typescript
export interface MxfSDKConfig {
    // Server connection
    serverUrl: string;                       // MXF server URL
    domainKey: string;                       // Domain key for SDK authentication

    // User authentication (one of these is required)
    accessToken?: string;                    // Personal Access Token (RECOMMENDED)
    userId?: string;                         // User ID (with JWT)
    userToken?: string;                      // JWT token
    // username/password deprecated - use accessToken instead

    // Optional settings
    secure?: boolean;                        // Force HTTPS
    reconnection?: boolean;                  // Enable reconnection (default: true)
    reconnectionAttempts?: number;          // Max transport retries (default: unlimited)
}
```

`connect()` remains pending through transient retries and resolves only after
`auth:success`. Set a finite `reconnectionAttempts` when the application requires
bounded retry; authentication rejection or configured exhaustion rejects.

### Channel Creation Config

Configuration for creating channels via `sdk.createChannel()`:

```typescript
interface ChannelCreationConfig {
    name: string;                            // Channel display name (REQUIRED)
    description?: string;                    // Channel description
    isPrivate?: boolean;                     // Private channel (default: false)
    requireApproval?: boolean;               // Require approval to join
    maxAgents?: number;                      // Max agents (default: 100)
    allowAnonymous?: boolean;                // Allow anonymous agents
    metadata?: Record<string, any>;          // Custom metadata

    // NEW: Channel-level tool access control
    allowedTools?: string[];                 // Restrict tools available in this channel
    systemLlmEnabled?: boolean;              // Enable/disable SystemLLM (default: true)
    mcpServers?: ChannelMcpServerConfig[];  // Pre-register MCP servers for channel
}

interface ChannelMcpServerConfig {
    id: string;
    name: string;
    command?: string;
    args?: string[];
    transport?: 'stdio';
    autoStart?: boolean;
    environmentVariables?: Record<string, string>;
    restartOnCrash?: boolean;
    keepAliveMinutes?: number;
}
```

## Usage Example

```typescript
import { MxfSDK, Events } from '@mxf-dev/sdk';
import type { MxfAgent } from '@mxf-dev/sdk';

// Initialize SDK with access token (recommended)
const sdk = new MxfSDK({
    serverUrl: 'http://localhost:3001',
    domainKey: process.env.MXF_DOMAIN_KEY!,
    accessToken: process.env.MXF_ACCESS_TOKEN!
});
await sdk.connect();

// Create agent with full configuration
const agent = await sdk.createAgent({
    // Required fields
    agentId: 'my-agent',
    name: 'My Analysis Agent',               // REQUIRED
    channelId: 'my-channel',
    keyId: process.env.AGENT_KEY_ID!,
    secretKey: process.env.AGENT_SECRET_KEY!,
    llmProvider: 'openrouter',
    defaultModel: '~anthropic/claude-sonnet-latest',

    // Optional: LLM settings
    apiKey: process.env.OPENROUTER_API_KEY!,
    temperature: 0.7,
    maxTokens: 100000,

    // Optional: Agent identity
    agentConfigPrompt: 'You are an analysis agent specialized in data processing.',
    capabilities: ['analysis', 'communication'],

    // Optional: Tool access control
    allowedTools: ['messaging_send', 'task_complete'],

    // Optional: Behavioral settings
    maxIterations: 15,                       // Increase for complex tasks

    // Optional: MXP settings
    mxpEnabled: true,
    mxpPreferredFormat: 'auto'
});
await agent.connect();

// Send message via channel service
await agent.mxfService.sendMessage('Hello, I am ready to help!');

// Listen for messages
agent.on(Events.Message.AGENT_MESSAGE, (payload) => {
    console.log('Received:', payload.data.content.data);
});
```

## Next Steps

- See [SDK Documentation](index.md) for complete usage guide
- Review [MXP Protocol](../mxf/mxp-protocol.md) for optimization features
- Check [API Documentation](../api/index.md) for REST endpoints
- Explore [Examples](examples.md) for practical implementations
