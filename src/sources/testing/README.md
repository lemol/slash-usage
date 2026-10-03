# Source fixtures

These Claude fixtures are **synthetic**, created from milestone 1's expected
shapes, not recorded responses. Every token, email and identity is a placeholder.
They exercise decoding and failure behavior without network or Keychain access.

Task 04 still requires scrubbed recorded responses from the enterprise and
non-enterprise machines. Replace or supplement these fixtures after authorized
recording; never commit the original responses or credentials.

The nested `organization.uuid` identity shape is corroborated by
[CodexBar's profile decoder](https://github.com/steipete/CodexBar/blob/main/Sources/CodexBarCore/Providers/Claude/ClaudeOAuth/ClaudeOAuthUsageFetcher.swift).
No implementation code from that project is included.
