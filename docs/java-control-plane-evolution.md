# Future Java control-plane evolution

This document records a post-V1 architecture direction. None of the remote components or endpoints below is implemented, advertised as available, or required to run Agent Review V1.

## Intended split

```text
TypeScript Edge Runtime
  - runs beside the selected repository
  - freezes Git state, executes local allowlisted evidence, and redacts output
  - keeps local review artifacts in local storage

          versioned HTTPS/JSON contracts

Java Control Plane
  - coordinates future remote jobs, policy distribution, and result intake
  - owns separate central storage
```

The TypeScript Edge Runtime and Java Control Plane must use separate local and central storage, with no shared database and no embedded Node runtime inside Java. The edge remains the owner of repository access and local process execution. Cross-language messages use versioned HTTPS/JSON contracts derived from language-neutral schemas, not TypeScript types, Node paths, or direct database records.

## Reserved future API shape

The following routes are design placeholders only and are not implemented in V1:

```text
POST /api/v1/runners/register
POST /api/v1/jobs/lease
POST /api/v1/reviews/{reviewId}/results
GET  /api/v1/policies/bundle
```

Before implementation, a later version must define authentication, authorization, tenancy, replay protection, job leasing and idempotency, artifact size limits, retention, audit logging, schema migration, and network failure behavior. V1 local storage and MCP behavior must not be treated as an implicit distributed-systems contract.
