# AI agents

The six-agent implementation and its authoritative contracts are described in [the agent runtime](agent-runtime.md). This supersedes the earlier proposed Intake/Product Retrieval/Business Rules stage names.

The Orchestrator classifies and selects a fixed supported path; Sales resolves products and quantities; CRM matches customers and proposes missing customer setup; Quotation delegates monetary work; Verification records findings and requests human approval; Communication requests a deterministic professional email draft. Every agent has strict schemas, versioned prompts and a narrow tool allowlist. Application services own tenant permissions, money, workflow state and human decisions.

See [runtime architecture, state diagrams, API usage, failure policies and trade-offs](agent-runtime.md) and [executed verification](agent-runtime-verification.md). Mock integration success does not establish live-model accuracy. No private reasoning is requested/stored and no message delivery tool exists.
