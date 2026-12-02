# Spec Delta

## MODIFIED Requirements

### Requirement: Model and limits
An agent SHALL use a model from "Models for agents" in Flowplan's AI settings (Administration → AI), or the default model for agents when none is chosen. Setup SHALL list only the active entries of that list and SHALL NOT ask personal-agents for models. An agent SHALL have a step limit of 5, 10 or 25 tool calls per answer (default 10). When the chosen model is no longer an active entry, the agent SHALL fall back to the default model for agents, and Setup SHALL say so.

#### Scenario: Model removed
- **WHEN** an administrator removes from "Models for agents" the model an agent was set up with
- **THEN** the agent answers with the default model for agents, and its Setup shows a warning naming the missing model

#### Scenario: Model list from the AI settings
- **WHEN** an editor opens the model choice in Setup while "Models for agents" holds `gemini-2.5-flash` and `gemini-2.5-pro`
- **THEN** Setup offers "Default · gemini-2.5-flash" and both models, and no request goes to personal-agents
