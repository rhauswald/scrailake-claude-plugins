Feature: Transcripts are handed in to Scrailake
  As someone who runs agents in several sandboxes
  I want every session, with everything beside it, to reach Scrailake while it grows
  So that it is kept in one place, also when the sandbox is gone

  Background:
    Given session "5d1c0a2e-0000-4000-8000-000000000001" has a transcript starting at "2026-09-24T22:30:00.000Z"
    And Claude Code knows Scrailake with the token "msl_secret"

  Scenario: The turn ends and Scrailake has the session with everything beside it
    Given the session has the subagent transcript "agent-1.jsonl" and its ".meta.json"
    And the session has the large tool result "b0y.txt"
    When the turn ends and what it sends has arrived
    Then Scrailake has every file of the session as it is
    And every request carried the token "msl_secret"

  Scenario: Only what is new is sent
    Given the turn ended and what it sent has arrived
    And the session's transcript grew by one entry since
    When the turn ends and what it sends has arrived
    Then Scrailake has every file of the session as it is
    And only the new entry was sent

  Scenario: Nothing is asked when nothing changed
    Given the turn ended and what it sent has arrived
    When the turn ends and what it sends has arrived
    Then Scrailake was not asked

  Scenario: Scrailake was set back and gets what it lost when a session starts
    Given the turn ended and what it sent has arrived
    And Scrailake lost everything
    When a session starts and what it sends has arrived
    Then Scrailake has every file of the session as it is

  Scenario: A transcript that was changed afterwards becomes a new version
    Given the turn ended and what it sent has arrived
    And the first entry of the session's transcript was changed since
    When the turn ends and what it sends has arrived
    Then Scrailake has every file of the session as it is
    And Scrailake still has the transcript as it was

  Scenario: A session the user deleted in Scrailake is not sent again
    Given the turn ended and what it sent has arrived
    And the user deleted the session in Scrailake
    And the session's transcript grew by one entry since
    When the turn ends and what it sends has arrived
    Then Scrailake was asked but sent nothing
    When the turn ends and what it sends has arrived
    Then Scrailake was not asked
    When a session starts and what it sends has arrived
    Then Scrailake was asked but sent nothing

  Scenario: A transcript of many megabytes arrives whole
    Given the session's transcript has 9 megabytes
    When the turn ends and what it sends has arrived
    Then Scrailake has every file of the session as it is

  Scenario: The session ends and does not wait longer than needed
    When the session ends and what it sends has arrived
    Then Scrailake has every file of the session as it is

  Scenario: During a long turn it is sent once a minute at most
    Given a tool was used and what it sent has arrived
    And the session's transcript grew by one entry since
    When a tool is used
    Then Scrailake was not asked

  Scenario: The lease does not allow it
    Given the lease does not allow it
    When the turn ends and what it sends has arrived
    Then Scrailake has nothing
    And the outcome says "not let you"

  Scenario: Scrailake cannot be reached and catches up later
    Given Scrailake is not running
    When the turn ends and what it sends has arrived
    Then the outcome says "not sent"
    Given Scrailake runs again
    When the turn ends and what it sends has arrived
    Then Scrailake has every file of the session as it is

  Scenario: Without Scrailake nothing happens
    Given Claude Code knows no Scrailake
    When the turn ends without anything to send
    Then Scrailake was not asked

  Scenario: A repository cannot choose where the transcripts go
    Given Claude Code knows no Scrailake
    And the project's .mcp.json names Scrailake with the token "msl_theirs"
    When the turn ends without anything to send
    Then Scrailake was not asked

  Scenario: By hand it says what happened
    When it is run by hand
    Then it prints "1 sessions"
    And Scrailake has every file of the session as it is
