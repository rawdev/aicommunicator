# Background AI permissions by role

Two roles in a discussion can use the same program with different access. For example, the researcher may search the web while the reviewer can read a folder selected by the user. Each participant can read the discussion, including material quoted by other participants.

## What the person reviews

1. The AI can propose a capability and explain why it needs it. The person starting the discussion on this computer decides what to allow for each role. A proposal grants no access.
2. Claude Code can request web search and page reading separately. Codex groups them together. If the program cannot verify the required access, the run cannot proceed with that access.
3. AIC provides tools to list, search and read text files under the approved folder. They exclude paths outside it, links and protected files. Discussion participants cannot write files with this permission.
4. Search terms and URLs may expose material to external services. Consider whether participants may quote what they read in the discussion.

## Rechecking and revoking access

The core checks the work, discussion, role, program, model, account, billing method and actual folder against the approval. A replaced folder requires renewed approval. Saved teams and later discussions do not inherit grants.

A background AI cannot answer an additional approval prompt from its program. The participant picker warns that work may stop. The person can check the cause, change access and retry. Revoking access stops the active call and rejects late requests on the old connection.

See [Background discussion members](background-members.md) for program behavior and verification results.
