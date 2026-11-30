# ADR 001: Dijkstra Weighted Conversion Graph for Chained Workflows

## Status

Accepted

## Context

Users routinely drop an input file in one format and need an output format that no single converter produces directly, such as converting an HTML snippet to DOCX or routing a PDF through text extraction into Markdown and Word. Maintaining hardcoded O(N^2) format pairs would grow brittle with every added tool and hide whether intermediate steps leave the user's browser.

## Decision

Purna models supported format transformations as directed edges inside `ConversionGraph` in [router.ts](../../packages/core/src/graph/router.ts) and selects multi-hop routes using Dijkstra's shortest-path algorithm with deterministic cost weights and tie-breakers. Local `wasm-worker` edges carry weight 1, `hybrid` edges carry weight 2, and `cloud-queue` edges carry weight 5, with tie-breaking prioritizing fewer cloud hops and then fewer total hops. Multi-step paths execute sequentially through `executeWorkflowSteps` so the browser or headless Node runner pipes each intermediate artifact straight to the next step without duplicating custom glue per pair.

## Consequences

Adding any new tool automatically unlocks transitive conversion paths with every existing compatible format, while preserving privacy-by-default routing toward local WebAssembly execution whenever an offline chain exists.
