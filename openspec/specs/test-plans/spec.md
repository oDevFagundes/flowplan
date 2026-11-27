# test-plans Specification

## Purpose

A test plan is a Flowplan database whose records are functional test cases, grouped in suites and linked to the stories or requirements they test.

## Requirements

### Requirement: Create a test plan from the New page dialog
The New page dialog SHALL offer "Test plan" as a kind of database, next to Tasks, Documents, Contacts, Flashcards and Empty. Creating it SHALL make a database page with the test case fields and views below. The choice SHALL be hidden when the Test plans feature module is switched off for the workspace.

#### Scenario: Create a test plan
- **WHEN** a person chooses Database → Test plan, names it "Complaint handling · Test plan" and selects Create page
- **THEN** a database page with that name is created, with the fields Title, Suite, Priority, Pre-conditions, Steps, Expected output, Requirement, Requirement link and Last result, and the views "Test cases" and "Runs"

#### Scenario: Module switched off
- **WHEN** an owner has switched off the Test plans module for the workspace
- **THEN** the New page dialog does not offer Test plan, and existing test plans show their table views but not the Runs view

### Requirement: Test case fields
Each record of a test plan SHALL be one test case with these fields:
- **Title** (text)
- **Suite** (select)
- **Priority** (select: High, Medium, Low)
- **Pre-conditions** (text)
- **Steps** (text): the input, one step per line
- **Expected output** (text)
- **Requirement** (relation to a database the person chooses)
- **Requirement link** (url)
- **Last result** (select: Passed, Failed, Blocked, Skipped, Not run)

All of them SHALL be ordinary database fields. People can rename, hide, reorder or add fields, and use them in filters, sorts, groups, dashboards, CSV export and the API like in any database.

#### Scenario: Group test cases by suite
- **WHEN** a person opens the "Test cases" view of a new test plan
- **THEN** the records are grouped by Suite

#### Scenario: Add a field
- **WHEN** a person adds a field "Component" to a test plan
- **THEN** the field is saved like in any other database, and runs started afterwards copy its value with each case

### Requirement: Suites
A suite SHALL be an option of the Suite field. A test plan SHALL offer a New suite button that adds one. Adding an option adds a suite, and renaming an option renames the suite in the table views. A test case without a suite SHALL belong to "No suite".

#### Scenario: Add a suite with the New suite button
- **WHEN** a person who may change the plan's properties selects New suite in a table, list or board view of a test plan and enters "Closing and reporting"
- **THEN** "Closing and reporting" is added as an option of Suite, the views grouped by Suite show it as an empty group at once, and test cases can be added to it there

#### Scenario: A suite that already exists
- **WHEN** a person enters a suite name that already exists (ignoring case)
- **THEN** no suite is added and the dialog says that the suite already exists

#### Scenario: Cases without a suite
- **WHEN** a test case has an empty Suite
- **THEN** grouped views show it under "No suite", and a run can include "No suite" like any other suite

### Requirement: Link a test case to its requirement
A test case SHALL be able to point to the story or requirement it tests through the **Requirement** relation to a record of another Flowplan database, the **Requirement link** to any URL (such as a Jira issue), or both. When creating the plan, the person MAY choose the relation's database; without one the plan SHALL have no Requirement relation (a relation needs a target) and keep the Requirement link.

#### Scenario: Relation to a stories database
- **WHEN** a test case's Requirement is set to the record "US-101 Customer registers a complaint" of the database "User stories"
- **THEN** the test case shows that record as a link that opens it

#### Scenario: No requirements database chosen
- **WHEN** a person creates a test plan without choosing a Requirements database
- **THEN** the plan has every other preset field, including Requirement link, but no Requirement relation, and its fields can be edited and saved

#### Scenario: Link to Jira only
- **WHEN** a test case has Requirement link `https://example.atlassian.net/browse/CH-101` and no Requirement
- **THEN** the test case shows the link and opens it in a new tab

### Requirement: Requirement coverage from the test plan
Because Requirement is an ordinary relation, a view of the test plan grouped by Requirement SHALL show, for each story, the test cases that point to it and their Last result. No coverage screen specific to test plans is required. Stories that no test case points to do not appear in this view.

#### Scenario: Group test cases by requirement
- **WHEN** a person adds a table view to the test plan grouped by Requirement
- **THEN** each group is one story with its test cases and their Last result, and test cases without a Requirement are under "No Requirement"
