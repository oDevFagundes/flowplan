# comment-mentions Specification

## Purpose

Lets a person pick who to mention, people and agents, while writing a comment on a page or a record, so mentions are found without remembering exact names or handles and reach the right person or agent.

## Requirements

### Requirement: Mention list in page and record comments
Typing `@` at the start of the comment box or after a space SHALL open a list of mention choices floating next to the comment box of a page or a record. The list SHALL close when the person types a space without a match, removes the `@`, presses Esc, or leaves the box.

#### Scenario: List opens
- **WHEN** a member types "Can @" in the comment box of a page
- **THEN** a list opens with the agents and people they can mention

#### Scenario: No list inside a word
- **WHEN** a member types an e-mail address such as "ana@example.test"
- **THEN** no list opens

#### Scenario: Esc closes the list
- **WHEN** the list is open and the member presses Esc
- **THEN** the list closes, the typed text stays, and pressing Esc again does not discard the comment

### Requirement: Agents and people in two groups
The list SHALL show agents first, then people, each under its own heading. Agents SHALL show their name and handle; people SHALL show their name. As the person types after `@`, both groups SHALL narrow to entries whose name or handle contains the typed text, ignoring case.

#### Scenario: Narrowing
- **WHEN** a member types "@rel"
- **THEN** the list shows the agent "Release QA assistant" (@release-qa-assistant) and no person whose name lacks "rel"

#### Scenario: Nothing matches
- **WHEN** a member types "@zzz" and no agent or person matches
- **THEN** the list says that no person or agent matches "zzz"

### Requirement: Only agents the person can mention
The list SHALL offer only agents the person can mention on that page or record: active, with mentions switched on, the page inside the agent's context, and a person allowed to use it. Agents the person cannot mention SHALL be left out, not shown disabled.

#### Scenario: Mentions off
- **WHEN** an active agent has mentions switched off
- **THEN** it does not appear in the list

#### Scenario: Page outside the context
- **WHEN** an agent's context does not include the page being commented on
- **THEN** it does not appear in the list on that page

#### Scenario: Agents module off
- **WHEN** the agents module is switched off for the instance
- **THEN** the list shows people only, without an Agents heading

### Requirement: Agent limit while writing
An agent already mentioned in the comment SHALL not be offered again. Once the comment mentions 3 agents, the list SHALL offer no more agents and SHALL still offer people.

#### Scenario: Already mentioned
- **WHEN** the comment already contains "@release-qa-assistant" and the member types another "@"
- **THEN** Release QA assistant is not in the list

#### Scenario: Three agents
- **WHEN** the comment already mentions three agents and the member types "@"
- **THEN** the list shows people only

### Requirement: Renamed agents
An agent's old handle that is still reserved SHALL be found when typed, and the list SHALL show it as "@old renamed to @new". Picking it SHALL insert the agent's current handle.

#### Scenario: Old handle
- **WHEN** a member types "@qa" and the agent once called "@qa" is now "@pruefer-testlaeufe"
- **THEN** the list shows "@qa renamed to @pruefer-testlaeufe", and picking it inserts "@pruefer-testlaeufe "

### Requirement: People who may read the comment
The list SHALL offer only members who may read the page, and for a record comment the record. A guest SHALL be offered no one but themselves.

#### Scenario: Private record
- **WHEN** a member comments on a record that Jonas may not read
- **THEN** Jonas is not in the list

#### Scenario: Guest
- **WHEN** a guest types "@" in a comment
- **THEN** the list offers no member of the workspace other than the guest

### Requirement: Picking a choice
Picking an entry SHALL replace the typed `@` text with the mention followed by a space and keep the cursor after it: `@handle` for an agent, `@Full Name` for a person. ↑ and ↓ SHALL move through the entries, Enter or Tab SHALL pick the highlighted one, and a click SHALL pick the clicked one. While the list is open, Enter SHALL pick and not post the comment.

#### Scenario: Keyboard
- **WHEN** a member types "@an", presses ↓ to "Ana Ribeiro" and presses Enter
- **THEN** the text reads "@Ana Ribeiro " and the comment is not posted yet

#### Scenario: Mouse
- **WHEN** a member clicks "Release QA assistant" in the list
- **THEN** the text gets "@release-qa-assistant " and the cursor is after it

### Requirement: A picked person is notified
Posting a comment with a person picked from the list SHALL notify that person as a mention, once, as long as they may read the page or record.

#### Scenario: Mention notification
- **WHEN** a member picks "Ana Ribeiro" from the list and posts the comment
- **THEN** Ana gets one notification that she was mentioned in a comment on that page

### Requirement: A picked agent is mentioned
Posting a comment with an agent picked from the list SHALL mention that agent with the same effect as typing its handle by hand, as the agent mention rules define.

#### Scenario: Agent reply
- **WHEN** a member picks "Release QA assistant", writes a question and posts the comment
- **THEN** the agent is started for that comment and its reply appears as for a typed handle

### Requirement: Accessible list
The comment box and list SHALL follow the combobox pattern: the box SHALL announce whether the list is open and which entry is highlighted, entries SHALL be options with their name and handle as text, and every action SHALL be possible with the keyboard alone. Entries SHALL be at least 44 px high on touch screens.

#### Scenario: Screen reader
- **WHEN** a screen reader user types "@" and presses ↓
- **THEN** the screen reader announces that a list is open and reads the highlighted entry's name and handle
