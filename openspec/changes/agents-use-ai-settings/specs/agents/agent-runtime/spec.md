# Spec Delta

## MODIFIED Requirements

### Requirement: Starting and following runs
Flowplan SHALL check access, the AI switches, quotas and limits before starting a run, and SHALL resolve the provider for agents from its AI settings. It SHALL start the run on personal-agents with the agent's setup, the conversation, a context description, the run token and the provider. It SHALL follow the run's events, resume them after a dropped connection without starting the run again or resending the provider, store the answer, and count the reported tokens against the AI quota. When personal-agents can't be reached, starting a run SHALL be refused with "agents are unavailable".

#### Scenario: Quota used up
- **WHEN** a person whose AI quota is used up sends a message to an agent
- **THEN** the message is refused with the quota message, and no run is started on personal-agents

#### Scenario: Runtime unreachable
- **WHEN** personal-agents does not answer when a person sends a message
- **THEN** the person sees "agents are unavailable, try again later", and no run is recorded as started

#### Scenario: No provider usable by agents
- **WHEN** a person sends a message to an agent while the AI settings have no provider usable by agents
- **THEN** the message is refused with the reason and a pointer to Administration → AI, and nothing is sent to personal-agents

#### Scenario: Resumed after a dropped connection
- **WHEN** the connection to a run's events drops and Flowplan resumes with `Last-Event-ID`
- **THEN** the run is not started again, and the resume request carries no provider
