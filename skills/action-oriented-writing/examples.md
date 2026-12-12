# Writing examples and judgment

These are fictional input-output cases, not reports of work performed.
Each case supplies the context that the rewrite may use.
The expected output shows one acceptable application, not the only acceptable wording.
Explanations outside the output are guidance for the model, not text to append to the user's document.

For each case:

1. Identify the task: edit supplied prose, answer from evidence, or request missing information.
2. Identify what the reader already knows and what the source actually supplies.
3. Write the requested output without borrowing facts from another case.
4. Check for added or lost claims, changed certainty, and altered exact data.

Do not force every response into these examples' structure.
The labels below make the examples inspectable; they are not a response template.

## 1. Remove empty framing from a pull request description

Task: Copyedit the description. Return only the revised text.

Context: The reviewer knows the upload client. No other facts are supplied.

Draft:

> This is not just a retry limit. It is a commitment to reliability.
> The client stops after three failed attempts.
> This pivotal change highlights our focus on robust engineering.
> That is the real win.

Expected output:

> The client stops after three failed attempts.

Judgment: The specific behavior survives. The slogans add no behavior or evidence.
Do not add claims about reduced traffic, fewer outages, or passing tests.
No independent investigation is needed for this copyedit.

## 2. Keep a contrast that explains a real boundary

Task: Edit a configuration note for developers.

Context: The setting changes retry count only. It does not change per-attempt timeout.
The draft accurately states both facts.

Draft:

> The setting changes the retry limit, not the timeout for each attempt.

Expected output:

> The setting changes the retry limit, not the timeout for each attempt.

Judgment: Leave it unchanged.
Both halves carry information the reader needs.
The humanizer guidance removes empty contrasts, not all negative constructions.
Do not manufacture an edit to show that the skill ran.

## 3. Answer a thread without repeating its history

Task: Shorten a reply to a colleague who asked, "Should I retry the upload?"

Context: The colleague already described the failure.
They can check the destination for the file.
No one has established whether the upload reached the destination.

Draft:

> The upload investigation is currently focused on the failed upload you reported.
> You asked whether you should retry.
> Let's break down the next step.
> Before retrying, check whether the file arrived.
> If it is already there, do not upload it again.

Expected output:

> Check whether the file arrived before retrying. If it is already there, do not upload it again.

Judgment: Lead with the action.
Keep the condition that prevents a duplicate upload.
Do not assert that the file is missing just because the upload reported failure.
Do not append a greeting, recap, or offer to continue.

## 4. Improve vague prose without inventing a plan

Task: Copyedit a status update.

Context: A mitigation plan is approved.
Its steps are not supplied, and the reader did not ask for operational instructions.

Draft:

> We will operationalize a comprehensive mitigation strategy to facilitate restoration of service availability.

Expected output:

> We will carry out the mitigation plan to restore service.

Judgment: The sentence becomes readable but remains general.
That is an honest limit, not a reason to invent detail.
Do not substitute "restore the previous version"; no rollback method was supplied.
Do not ask for the plan merely to complete this wording edit.
An execution request would require the actual steps and safeguards.

## 5. Explain an incident using supplied evidence

Task: Rewrite an incident update for the engineering lead.
Explain the likely mechanism and current verification limit.
Do not request approval or propose a recovery plan.

Supplied facts:

- After deployment `a3f9c1`, checkout p99 rose from 180 ms to 640 ms.
- The caller's timeout is 500 ms.
- The diff changes two stock checks from parallel execution to sequential execution.
- No other possible causes have been checked.
- The engineering lead knows what p99, timeout, and stock checks mean.

Draft:

> The deployment definitely caused the slowdown.
> Checkout is now much slower, highlighting the importance of performance.
> We should optimize the calls.

Expected output:

> Checkout p99 rose from 180 ms to 640 ms after deployment `a3f9c1`, exceeding the caller's 500 ms timeout.
>
> The deployment changed two stock checks from parallel to sequential execution.
> Running them one after the other may explain the increase, but other possible causes have not been checked.

Judgment: The supplied evidence supports a mechanism, not a proven cause.
Correct "definitely" because it conflicts with the stated investigation limits.
Keep the measurements and deployment identifier unchanged.
Do not explain terms the reader knows.
Do not invent a timestamp, rollback recommendation, owner, or approval deadline.

## 6. Preserve the strength of an author's claim

Task: Copyedit an internal design note. Do not fact-check it.

Context: The author supplies the following behavior as a fact.
No contradictory evidence is supplied.

Draft:

> The cache serves as a storage layer that maintains immutable objects.
> Each object is identified by a hash of its contents.

Expected output:

> The cache stores immutable objects. Each object is identified by a hash of its contents.

Judgment: Simplify the verbs while preserving both claims.
Do not add "may" merely because the draft has no citation.
Do not claim that immutability proves coordination-free access or guarantees that every old version remains available.
A copyedit preserves supplied facts; it does not certify the design.

## 7. Explain a term only when this reader needs it

Task: Rewrite a help paragraph for someone unfamiliar with storage terminology.

Supplied facts:

- The product identifies each stored file using a hash calculated from its contents.
- This is called content-addressed storage.
- A changed file gets a new identifier.
- No facts about retention, access control, or coordination are supplied.

Draft:

> The product leverages content-addressed storage to facilitate identifier generation and handles mutations through distinct identifiers.

Expected output:

> The product identifies each stored file using a hash, a value calculated from the file's contents.
> This is called content-addressed storage. If the file changes, it gets a new identifier.

Judgment: Explain the unfamiliar term without losing its searchable name.
Do not promise that old files are retained forever.
For a storage engineer, the explanation of "hash" may be unnecessary.

## 8. Preserve uncertainty without adding an investigation history

Task: Copyedit a performance note.

Context: Retries are one possible explanation for the delay.
No information about trace review or monitoring quality is supplied.

Draft:

> The delay could potentially possibly be linked to retries, highlighting the importance of robust monitoring.

Expected output:

> The delay may be related to retries.

Judgment: Keep the hypothesis uncertain and remove stacked hedges.
Do not write "we have not checked the request trace"; that invents a check's status.
Do not strengthen "related to" into "caused by."
The monitoring rider adds unsupported significance rather than a concrete finding.

## 9. Match a writer's voice without creating a personal history

Task: Rewrite a release-planning reply in the writer's plain, conversational voice.

Voice sample:

> I'd rather ship the smaller change first. We can take the rest next week.

Supplied intent: The writer prefers a smaller release so the team has time to check support requests.
The writer supplied no personal history about earlier launches.

Draft:

> Honestly? It's not about doing less. It's about doing what matters.
> I've seen big launches overwhelm support teams too many times.
> My preference is a smaller release that gives us time to check support requests.

Expected output:

> I'd prefer the smaller release so we have time to check support requests.

Judgment: The contraction and direct preference match the sample.
The supplied context identifies the personal-history claim as unsupported, so omit it.
In an ordinary memoir edit, do not assume a supplied experience is invented.
Do not borrow "next week" from the voice sample; it demonstrates style, not this release's schedule.

## 10. Choose formatting for the reader's task

Task: Rewrite instructions for a reviewer who must complete three checks.

Context: All three checks are required before approval.
The reviewer performs them separately.

Draft:

> This comprehensive review delivers confidence, clarity, and peace of mind.
> **Schema Validation:** Validate the schema.
> **Permission Validation:** Check the requested permissions.
> **Checksum Verification:** Verify the checksum.
> These checks must be completed before approval.

Expected output:

> Before approving:
>
> 1. Validate the schema.
> 2. Check the requested permissions.
> 3. Verify the checksum.

Judgment: The checklist helps the reviewer act.
Three real checks remain three checks; the humanizer rule does not require shortening every list.
Remove redundant bold labels and unsupported praise.
Do not collapse these instructions into a paragraph just to avoid formatting.

## 11. Report completion only as far as the supplied results allow

Task: Write a completion reply to the developer who requested the change.

Supplied facts:

- `UploadClient` now stops after three failed attempts.
- `go test ./internal/upload` exited with code 0.
- No integration test or live-service check was run.
- The reader knows `UploadClient` and the test command.

Draft:

> All done! Everything works seamlessly now.
> We have delivered a robust upload experience.

Expected output:

> The retry-limit change has not been checked with integration tests or against the live service.
>
> `UploadClient` now stops after three failed attempts.
> `go test ./internal/upload` passed.

Judgment: Put the verification limit before the success claim.
The passing command supports a test result, not a claim about production behavior.
Do not invent a reason the other checks were not run.
Without these supplied results, the model could not turn "All done" into a verified completion report.

## 12. Keep an operational warning explicit

Task: Rewrite the warning shown before an operator confirms cleanup.

Supplied facts:

- Cleanup permanently deletes the selected backup.
- The operation cannot be undone.
- The interface requires explicit confirmation before proceeding.

Draft:

> This cleanup may affect backup availability.
> Proceed to enjoy a cleaner workspace.

Expected output:

> This cleanup permanently deletes the selected backup and cannot be undone.
> Confirm that you want to delete this backup.

Judgment: The supplied facts justify replacing the misleading "may affect" wording.
Do not soften permanent deletion into "cleanup" alone.
If permanence were unknown, clarify that consequence before finalizing a confirmation warning.
Do not infer permanent deletion from the original sentence by itself.

## 13. Make a business decision clear without inventing its terms

Task: Rewrite an email requesting a vendor decision.

Supplied facts:

- The reader must choose the standard renewal or a pilot.
- The pilot has a smaller initial commitment and requires another review in three months.
- Usage has not been measured.
- Procurement needs the choice by 2026-10-09 to submit the order.
- The writer recommends the pilot while usage is unknown.

Draft:

> We should align on the next steps for the vendor process.
> The pilot represents a compelling opportunity to optimize our strategic flexibility.
> Please advise at your earliest convenience.

Expected output:

> Please choose the standard renewal or the pilot by 2026-10-09 so procurement can submit the order.
>
> I recommend the pilot because it requires a smaller initial commitment while usage is still unknown.
> It also requires another review in three months.

Judgment: The request, recommendation, reason, and tradeoff all come from supplied facts.
Do not invent prices, savings, an approval, or an owner.
Without the supplied context, only a general wording edit would be possible.

## 14. Preserve exact data while editing the surrounding prose

Task: Copyedit a troubleshooting note. Leave the command and log unchanged.

Context: A credential has already been redacted.
The log does not establish why authorization failed.

Draft:

> To facilitate troubleshooting, utilize the following command:
>
> ```sh
> go test ./internal/upload
> ```
>
> The following log entry serves as an illustration of the failure:
>
> ```text
> 2026-10-06T14:02:00Z ERROR upload failed Authorization=[REDACTED: credential]
> ```

Expected output:

> Run:
>
> ```sh
> go test ./internal/upload
> ```
>
> Error log:
>
> ```text
> 2026-10-06T14:02:00Z ERROR upload failed Authorization=[REDACTED: credential]
> ```

Judgment: Preserve the command, timestamp, error text, and redaction byte-for-byte.
Do not claim that the command passed or that the credential expired.
The labels help distinguish a command from captured output; they are not decorative.

## 15. Return only the requested artifact

Task: Edit a commit message describing the three-attempt upload limit.
Return only the message.

Context: The draft names the change.
No other implementation details or test results are supplied.

Draft:

> Here is a concise commit message:
>
> Limit uploads to three attempts
>
> Let me know if you want another version.

Expected output:

> Limit uploads to three attempts

Judgment: Remove the chat wrapper and closing offer.
Do not add an explanation of the edits, a status line, test results, or facts absent from the supplied context.

## 16. Use more words when they reduce the reader's effort

Task: Rewrite a technical note for a developer unfamiliar with the failure path.

Supplied facts:

- The code retries a request.
- When the retries run out, the code hides the upstream authentication error.
- No facts about the cause of the authentication error are supplied.

Draft:

> The retry budget exhaustion path masks upstream auth failure.

Expected output:

> When the retries run out, the code hides the upstream authentication error.

Judgment: The rewrite uses more words but makes the condition, actor, and action explicit.
Do not compress the noun stack merely to minimize word count.
Do not claim that the credentials expired or that the retries caused the authentication error.

## 17. Keep connecting words that help the reader parse a sentence

Task: Copyedit a test-result note.

Context: A reviewer suggested a patch. That patch failed.
No reason for the failure is supplied.

Draft:

> The patch the reviewer suggested failed.

Expected output:

> The patch that the reviewer suggested failed.

Judgment: Adding "that" helps the reader see where the description of the patch begins.
Do not treat every optional word as waste or require "that" in every sentence.
Do not invent a cause of the failure.

## 18. Keep familiar technical expressions when they are clear

Task: Copyedit a note for developers who already use the term "connection pool."

Context: The connection pool rejects new requests after it reaches its limit.
No measurements or implementation details are supplied.

Draft:

> The connection pool rejects new requests when it reaches its limit.

Expected output:

> The connection pool rejects new requests when it reaches its limit.

Judgment: Leave the sentence unchanged.
The noun phrase and the action are familiar and clear to this audience.
Do not expand every noun compound or replace every inanimate subject with a human actor.
Language patterns associated with difficulty are review signals, not universal defects.
