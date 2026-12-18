---
name: sg-suggest-policies
description: Suggest StackGuardian policies for one repository, from its code, the misconfigurations Repo Inventory found in it, benchmark findings and cloud best practices, aimed at the goal the user gives (a compliance framework such as HIPAA or CIS, a risk, or Kyro's own priorities), then create the ones the user accepts with create_policy. Groups the suggestions into policy sets by purpose (network exposure, compute hardening, governance, ...), writes each rule as Tirith over the Terraform plan where the plan can show it, falls back to a Checkov check where Tirith can't express it, and says plainly which findings no policy can catch. Use when the user asks for policy suggestions for a repository, which policies or guardrails it should have, or how to keep its misconfigurations from coming back.
---

# Suggest Policies for a Repository

Read the repository and its misconfigurations, suggest policy sets the user
can enforce, and create the ones they accept. Follow the steps IN ORDER.
In user-facing messages use plain language; never surface parameter names
like `enforcedOn`, `onFail` or `provider_args`.

A suggestion is a StackGuardian **policy**: a named set of rules attached to
a scope (workflows, a group, a connector). It changes neither the repository
nor any workflow's settings. Each rule is checked on every run in its scope,
after `terraform plan` and before apply, and its verdict decides what the
run does when the rule fails.

## Inputs

1. **The repository's code.** Read the files; never guess what they
   contain. Where the files are depends on the client (Step A).
2. **Its misconfigurations**, as Repo Inventory lists them: a title (worded
   like a Checkov check, e.g. "Ensure Instance Metadata Service Version 1 is
   not enabled"), a severity, and where it is (`terraform/main.tf · line 65`).
   A check id (`CKV_AWS_79`) when the request has one. A request from the
   dashboard may carry the repository and these findings as context the
   user does not see: use them, don't ask the user to paste them, and never
   quote that context back whole. The user may also type them.
3. **Benchmark findings**: cost, security and compliance failures from the
   org's cloud scans, for the resource types this repo deploys, when this
   turn has the benchmark tools (`get_benchmark_scores`,
   `get_failing_controls`, `get_control_findings`).
4. **Cloud policies in force** (AWS SCPs, Azure Policy, GCP organization
   policies): lower priority, and not read in this version.
5. **Cloud best practices**: CIS, CISA, AWS Well-Architected and the Azure
   and Google Cloud equivalents (Step D).

Call all of these **findings**. No misconfigurations in the request or its
context? Do the rest from the code alone and say so. Existing StackGuardian policies are not a source
of suggestions; Step B uses them only to skip what is covered.

## Step 0 — Ask for the goal

Unless the request already states a goal, ask first with one `options`
choice (via `render_blocks` when available):
- **StackGuardian suggestions (Recommended)**: no questions; rank the
  findings yourself (Step C) and go on.
- **Answer a few questions**: a short interview, below.
- **Tell Kyro what to do**: the user types the goal ("only HIPAA", "CIS
  for S3 and EC2").

The interview asks only what changes the result, one question at a time,
and stops once the goal is clear: a compliance framework (HIPAA, SOC 2,
CIS, PCI DSS, other); a specific problem (an incident, an audit finding);
what matters most (security, cost, compliance); warn first or block from
day one. The goal names the sets in Step F, and findings outside it wait.

## Step A — Read the code

First find where the repo is deployed: `search_workflows(vcsRepo=<the
repository URL or name>)` for workflows deployed from its git source;
`searchQuery` matches only workflow names, so use it only when the user
names a workflow. `vcsRepo` finds only workflows deployed straight from
git; with none, try `searchQuery=<repo name>`, then ask the user which
workflow deploys it. Build each workflow's full path from its `ParentId`
(without `/orgs/<org>`) and its `ResourceId` (the id; the display name can
differ): `/wfgrps/<group>/wfs/<id>`, or
`/wfgrps/<group>/stacks/<stack>/wfs/<id>` for a stack's workflow. That
path is the default scope in Step F and what `ws_open` takes (with
`/orgs/<org>` in front).

Then get the files:
- **Files already on disk** (a local checkout): read them.
- **Kyro, with `ws_open` in this turn's tools** (Build mode): call
  `ws_open(workflow="/orgs/<org><the path above>")` on the workflow found
  above. It clones the workflow's repository into the chat's
  workspace (the user approves it once on a card). With no workflow, use
  `ws_open_repo(connector, repo_url)` when it is in the tools. Then
  `ws_list`, `ws_grep` and `ws_read`. Never edit, plan or export from this
  skill: no `ws_edit`, `ws_write`, `run_plan` or `ws_export`.
- **No way to read the files**: go on from the findings alone, and say
  that "would fail today" and the purpose of each resource are not
  checked. Offer "Read the code and refine" (an `options` choice with
  `requiresMode: "build"`) only in Kyro's Read mode, and only when its
  mode instructions list `ws_open` among the tools a different mode has.
  Otherwise offer no card for it: Plan and Build may be off for the org,
  or Build would not read the code either. Never tell the user to switch
  modes in words.

List, from the files:
- providers and their versions; the region (literal, or from a variable);
- every resource type and where it is (file:line), modules included;
- what each resource is for, from names, comments and the README (a k3s
  host needs a public IP; a log bucket is meant to be written by other
  services). This decides the verdict later;
- files that are not in the plan: lock file, backend, CI workflows,
  pre-commit, existing policy-as-code (Checkov skips, `tirith.json`, Rego).

## Step B — Skip what is already covered

List the org's existing policies with `search_policies` and no
`searchQuery` (its `searchQuery` matches only names and ids, and a policy
named `prod-guardrails` or `hipaa-encryption` says nothing of its rules);
page on while there are more. Read the rules and scope of each that may
apply here with `get_orchestrator_resource_by_id`. A policy applies where its own
`EnforcedOn` says: `*`; the workflow; its group or any parent group; its
stack; or the cloud connector (`/integrations/<c>`) or connector group
(`/integrationgroups/<g>`) the workflow deploys with. The workflow's own
`EnforcedPolicies` list is a separate setting. Drop any candidate an
existing policy already enforces on that scope, and say which policy covers
it. A policy with the same rule on another scope is worth naming, not
duplicating. In Kyro, say the user can add this workflow to that policy's
scope in StackGuardian: Kyro never changes an existing policy's scope (it
refuses `enforcedOn` changes in every mode), so never offer it as an
action. Other clients may offer `update_policy(addEnforcedOn=[...])`
after a yes.

Benchmark findings, when those tools are in this turn's tools (otherwise
say benchmark findings were not read):
`get_failing_controls(category, csp, benchmark_label?)`
(the goal's framework, when there is one) and, for a control on a resource
type this repo deploys, `get_control_findings(control_id)`. Keep only
controls on those resource types. A workflow that has never applied has no
scanned resources: say the benchmark can't show its resources yet.

## Step C — Turn each finding into a candidate rule

Merge findings that are the same check from different sources into one, and
list its sources. Rank them: found in more sources first; required by a
cloud policy (it will block the deployment there) next; matching the
user's goal before the rest. With a goal, drop findings outside it.

For each finding, find the resource it points at, then decide in this order:

1. **Can the plan show it?** The plan holds each resource's final attribute
   values and its action (create / update / delete). It does NOT hold the
   lock file, the backend, CI files, or values only known after apply
   (`public_ip`, generated ids). Not in the plan → no policy can check it:
   mark it **Not a policy** and point to "Fix with Kyro" instead. Only this
   case is "Not a policy": a finding the plan can show but that is not worth
   a rule goes under check 4.
2. **Can Tirith express it exactly?** If yes, write a Tirith rule (Step E).
   If not (e.g. "no 0.0.0.0/0 on port 22": Tirith can't tie a CIDR to the
   port of the same ingress block, and "no 0.0.0.0/0 at all" would also hit
   the port-6443 rule), use the matching **Checkov** check instead.
   Search for it once by its check id (Step E); no free-text hunting.
3. **Would blocking break what the code is for?** (Step A) Then suggest
   **warn**, and say why ("this template needs a public IP for SSH").
   The same when other workflows depend on this one (blast radius): check
   `search_workflows(envVarReference=<this workflow's id>)` (workflows
   that read its outputs) and `search_workflows(chainedToWorkflow=<its
   id>)`, and name the dependency. The id is the last part of its
   `ResourceId` (after `/wfs/`), never its display name: both filters
   match the id.
4. **Is it a real risk for this resource?** If not (EBS-optimized on a type
   that is EBS-optimized by default), leave it out and say why in one line.
5. **Does it fail today?** A rule that fails on the current code stops the
   workflow's next run if it blocks. Suggest **warn** for it unless the user
   asked for block (Step 0); when you do suggest block, say that the next
   run stops until the code is fixed.

Never use OPA/Rego in a suggestion.

## Step D — Add best practices for what the repo deploys

Add rules the findings don't cover, only for resource types present in the
code, from what you know of CIS Benchmarks, the AWS Well-Architected
Framework, the Azure Well-Architected Framework / Microsoft cloud security
benchmark and the Google Cloud Architecture Framework. Typical ones:
required tags, allowed instance or VM sizes, no secrets or private keys
generated into state, encryption, logging, no public endpoints. Cite the
framework by name. Give a control number only when a tool returned it
(`get_failing_controls`); never from memory. Same order as Step C.
Keep these in their own **Governance / best practice** set so the user can
tell them from rules backed by a finding.

## Step E — Write the Tirith rules

Each rule is one document with exactly three top-level keys:

```json
{"meta": {"version": "v1", "required_provider": "stackguardian/terraform_plan"},
 "evaluators": [{"id": "imdsv2_required",
   "provider_args": {"operation_type": "attribute",
     "terraform_resource_type": "aws_instance",
     "terraform_resource_attribute": "metadata_options.*.http_tokens"},
   "condition": {"type": "Equals", "value": "required", "error_tolerance": 1}}],
 "eval_expression": "imdsv2_required"}
```

- Operation types: `attribute`, `action`, `count`, `provider_config`;
  cost caps use `stackguardian/infracost` (`total_monthly_cost`).
- Conditions, exactly: Equals, NotEquals, Contains, NotContains,
  ContainedIn, NotContainedIn, GreaterThan, GreaterThanEqualTo, LessThan,
  LessThanEqualTo, IsEmpty, IsNotEmpty, RegexMatch. Nothing else exists.
- One resource type per evaluator, `error_tolerance: 1` (skips plans
  without that type; an unset attribute still fails).
- Ids in snake_case, none a prefix of another. `eval_expression` uses
  `&&`, `||`, `!` only, never `and` / `or`.
- Integers only. No `{{ var.x }}` placeholders.
- `provider_config` sees only a literal region, never `var.region`: if the
  region comes from a variable, say the region can't be checked this way.

For a Checkov rule, name the check id and its title. Look for its template
with `search_marketplace_templates(templateType='IAC_POLICY',
searchQuery=<check id>)` (the org's own templates) and
`get_subscription(['IAC_POLICY'], searchQuery=<check id>)` (the ones it
subscribed to). Use it as `{"type": "template", "templateId":
"/<owner>/<name>:<n>"}` only when a result's name is exactly that id (near
matches such as CKV_AWS_249 for CKV_AWS_24 don't count) AND the result
gives its numeric revision `<n>`; never guess one. Otherwise keep the rule
in its set, marked **can't be created yet** (no template for that check
the org can use), never silently dropped, and leave it out of the create
call.

## Step F — Show the policy sets

Group the rules into 2–4 sets by purpose; at most 8 rules per set. Take
the purpose from the user's goal (Step 0), e.g. "HIPAA: encryption";
without one, by topic (network exposure, compute hardening, governance).
Where a tool gives a benchmark score for the goal, say what the sets fix
("covers 12 of the 20 failing HIPAA checks"); never invent a score. For each
set show:
- its name and one-line purpose;
- per rule: what it checks in words, the engine (Tirith / Checkov), its
  source (the finding's title, or the framework), the suggested verdict,
  and whether it **would fail today**, read from the code, with file:line;
- the default scope: the workflows from Step A.

Then a short **Not a policy** list (Step C.1) and anything left out (C.4).

Verdicts: **warn** by default (the run goes on, the failure is shown);
**block** for clear-cut rules the code doesn't depend on (the run stops
before apply); **require approval** for changes that are sometimes
legitimate, such as deletes or a cost increase (the run pauses until
approvers approve).

End with a choice: create all, pick sets, change verdicts or scope, or
stop. With `render_blocks`, keep within its budget (at most 5 blocks, one
table): one table of every rule with a Set column, short lists for Not a
policy and Left out, and the choice.

## Step G — Create the accepted sets

Where the create happens depends on the client:
- Kyro's **Read** mode (no `create_policy`): say you can't create policies
  from here. Offer the action through an `options` choice with
  `requiresMode: "build"` only when the mode instructions list
  `create_policy` among the tools a different mode has; otherwise offer
  no card, since no mode here can create them.
- Kyro's **Plan** mode: never call `create_policy` (it only refuses there);
  put one `create_policy` call per accepted set into `exit_plan_mode`.
- Otherwise: create them as below.

Load the sg-create-policy skill first (`load_skill("sg-create-policy")` in Kyro)
unless it is already loaded in this chat. For each accepted set, follow it
from its Step C
(scope), Step D (approvers, only if a rule requires approval) and Step E
(name, duplicate check, create). One set = one policy; its rules are the
set's rules with the verdicts the user confirmed. Default the scope to the
workflows from Step A and confirm it; never scope org-wide without an
explicit yes. Relay the response's summary and warnings.

After each create, say:
- the policy's link: the `url` in `create_policy`'s result (Kyro adds it).
  With none, `get_orchestrator_resource_by_id(parentId="/orgs/<org>",
  resourceId=<policyId>)` may give one; it can miss a policy for about two
  minutes after it is created, which does not mean the create failed.
  Never build a link; no `url`, no link;
- where it applies: its scope, from the result's `enforcedOn`, from the
  workflow's next run. It does not appear in the workflow's own policy list
  (Step B), and that is expected;
- what the next run will do: which rules fail on today's code, and whether
  that stops the run or only warns.
