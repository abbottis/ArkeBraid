# Architecture decision records

This directory records the durable architectural decisions behind ArkeBraid.
Each ADR captures one decision, why it was made and what it rules out. ADRs are
added when a decision is not obvious from the code or when a rejected
alternative should be remembered. They are not a running log of every choice.

- [0001 — Work record boundary](0001-work-record-boundary.md)
- [0002 — Optional human review boundary](0002-task-review-boundary.md)
- [0003 — Harness outcome trust boundary](0003-harness-outcome-trust.md)

## Decision template

Copy this template into a new `NNNN-kebab-case-title.md` file. Replace every
placeholder; delete any section that does not apply.

```markdown
# NNNN — Short decision title

- Status: Proposed | Accepted | Superseded by NNNN | Deprecated
- Date: YYYY-MM-DD

## Context

What situation made a decision necessary? What constraints, evidence or
precedents matter? Link to the relevant issue, roadmap item or external system.

## Decision

What was decided? State the boundary or mechanism in one or two sentences, then
add the detail needed to apply it consistently.

## Alternatives considered

What was rejected and why? Keep this short; it exists to prevent the same
argument from recurring.

## Consequences

What does this decision make easier or harder? What must not be done because of
it? Name any follow-up work explicitly as a proposal if it is not implemented.
```

## Conventions

- Use four-digit, zero-padded numbers in filename order.
- Keep the index in numerical order.
- A superseded ADR keeps its number and points to the ADR that replaced it.
- ADRs describe decisions, not project status. Current shipped behaviour belongs
  in the [product contract](../PRODUCT_CONTRACT.md) and the API documents; work
  sequencing belongs in the [roadmap](../ROADMAP.md).
- ADRs are for case-specific material design decisions. A routine change or a
  factual documentation correction does not require one.
