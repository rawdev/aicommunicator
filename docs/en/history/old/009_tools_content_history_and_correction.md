# aicommunicator discussion conclusion: adding tools, history of content, and correction on screen

> English translation of [the Korean original](../../../ko/history/old/009_tools_content_history_and_correction.md). The Korean file is the source.

- Written: 2026-10-30
- Discussion: rawdev, Codex
- Compiled by: Codex
- Earlier document: [008 nodes and relations are tools](008_node_relation_as_tools.md)
- Current decisions: [999 decisions](../999_decisions.md)

## 1. AIC and tools

AIC is a tool that makes conversation work between AI and people. The person and the AI define together the tools needed for the work, and make and handle content with those tools.

Nodes and relations are the definitions of those tools. For a novel, you decide nodes such as fact and scene, and the relations that make use of them. A relation defines how a node behaves. Which tools are needed is decided by the person and the AI for each task, and AIC does not decide in advance the kinds and relationships of every task.

The question when reviewing tools is **whether the defined tools are enough to realize the desired content**. The completeness of example content is kept apart from the sufficiency of the tools. Content that is weak because the tools were used badly is not judged as a lack in the tools themselves. The novel content in 008 is read as an example that explains the tools.

## 2. Tools do not change; they are added

Nodes and relations have ids that the person and the AI use to point to the same thing. Tools already defined are kept as they are. When a new concept is needed, a node or relation with a new id is added. The definition of the same id is not changed to make it a different tool.

The tools growing during work means that needed tools are added, not that existing tools are edited and reused. The same principle applies when redesigning the system that describes the work.

When a new tool is needed, the person or the AI proposes it and the two agree. **Agreement happens before the tool is used.** This principle applies equally to the person's screen operations and to the AI's work.

A new conversation can start from a template built into AIC, a template the user defined, or a template shared with them. The tools to use in that conversation are agreed by the person and the AI.

## 3. All history represents changes in content

What accumulates in history is the changes in the content worked on with the tools. It is not interpreted as a change log of the tool definitions themselves. Moving the order of scenes or editing the manuscript is a change in content, and the definitions of the nodes and relations that handle that content are kept.

Section 5.3 of 008 is an example showing the process of adding tools. Its heading, 'history of the tools', is not used as AIC's definition of history. Tools being added to a template is kept apart from the content written with those tools changing.

The history of content is not deleted or overwritten but accumulates, and it records who changed what. The person and the AI point to the same history point to check and restore content. The time AIC deals with is the order of history, and time inside the work is handled with relations agreed on in the task.

## 4. The latest state shows on screen right away

There is one common history, and the person and the AI continue into their own histories from the common point where they started editing. What the person operated accumulates in the person's history, and what the AI changed accumulates in the AI's history. When more participants join, each has its own history.

The last step of each history shows on screen right away. The person can see their own result, the AI's result and a third party's result, and notice the differences. The AI may also find a difference. The screen shows the content in a form familiar for that work.

When a difference shows up, the person instructs and the AI corrects. The AI may also explain the difference first and propose an edit. The corrected result shows on screen again, and that change in content continues in history.

**This correction is itself the merging process.** No separate merge command or independent merge stage is added to the collaboration flow. Each one's history can be kept separately, and the reference to check together is the common history.

If the person moves on without saying anything, it is confirmed. There are no judgment states such as proposed or fixed. If something needs fixing, you point to that content or history point and fix it again. The principle of agreeing before using a new tool and the flow of confirming and correcting while looking at results made with tools in use apply together.

### 4.1 How the AI recognizes differences

The person and the AI share the current result of each history. The person mainly recognizes changes through the screen, and the AI recognizes differences by reading the current result together with the related history. History is the evidence for checking what changed and how the result was reached.

For example, when the common scene order is 1, 2, 3, if the person moves scene 3 to the front, the result is 3, 1, 2, and if the AI moves scene 2 to the front, the result is 2, 1, 3. The AI can compare the two results and the change records and explain that they differ in which scene comes first. Why it was changed that way requires looking at the recorded words and context together. Intent that is not in the records cannot be known from history alone.

If history holds only deltas, the current result is reconstructed by applying the changes to the starting state. AIC does this reconstruction and provides it. Just as it builds and shows the screen to the person, it lets the AI read the same result. It does not leave the AI to guess the current state from the records alone. The concrete storage format and reconstruction method are separate design matters.

The layout or movement of a picture may have important differences that records and structured results alone miss, so if needed the AI also checks the actual screen or playback result. Changes that already happened are checked with the current result, history, and the screen or playback as needed, and when results that will happen must be checked, simulation can be used. Simulation is not required for recognizing every change.

Finding a difference is kept apart from understanding its meaning or intent. Passing on the current result and history does not by itself guarantee understanding. The person and the AI align their understanding by explaining the differences found and correcting the result.

## 5. Flow of work

1. The person and the AI agree on the tools to use for the work.
2. Content is made or edited with the agreed tools. Changes in content accumulate in each one's history.
3. The last state of each history shows on screen right away, and the AI reads the same current result and related history. If needed, it also checks the screen or playback result.
4. When the person or the AI finds a difference in results, it is explained, and the AI corrects it following the person's instruction.
5. The corrected content shows on screen again and continues in history.
6. When the tools needed for the work fall short, a new tool is proposed, agreed on, then added and used.

The design is made concrete around screen display and correction of results. DB structure, storage format, and the concrete implementation of execution and delivery are not decided in this document.

## 6. Experiments

The first case is a sequence of novel scenes. Before implementation, the person and the AI do a communication experiment without code while looking at the same picture. The example in 008 is used, but adding tools is kept apart from the history of content, and the experiment follows the flow below. The scene numbers and operations below are examples for the experiment and are not a storage contract.

### 6.1 Template and agreement on tools

Starting from a template, the person and the AI check together the meaning and behavior of the nodes and relations and agree on the tools to use. See whether both participants can explain the same tools.

### 6.2 Adding needed tools

Present content that is hard to handle with the current tools. The person or the AI proposes the missing tool, and after agreeing, it is added with a new id and used. See whether the needed expression can be made without changing the definitions of existing tools.

### 6.3 Checking the same result

Put the agreed tools, the content written with them, and the screen together and check whether they point to the same target. Check which tools were used to produce that result, and what changes on screen when the content changes. Do not judge the sufficiency of tools by the completeness of example sentences.

### 6.4 Each one's content changes and correction

First agree on the tools that handle scene order. The common content is the order of scenes 1, 2, 3. The person moves scene 3 to the very front, and the AI moves scene 2 to the very front. Both sides use tools already agreed on, and do not create new nodes or relations at will.

Show each one's last state on screen, and give the AI the same current result together with the related history. Have the AI explain the scene order of the two results and the changes that produced them. Check whether the difference the person saw on screen matches the AI's explanation. If the person instructs 'let's go with the order of scenes 3, 1, 2', the AI corrects it, and the corrected common result is checked together. No separate 'merge' command is used.

What to check is whether each one's content changes remain in history, whether the difference shows in the final results, and whether they point to the same content after correction. Tool definitions are kept throughout this experiment. This experiment replaces section 6.6 of 008.

### 6.5 Checking and restoring content

Point together to a specific point in the history of the previous experiment to check the scene order at that time and restore it. See whether they look at the same point and check the same content. What is restored is the state of the content, not a past version of the tool definitions.

### 6.6 Reusing templates

Save a template that includes the added tools and use it in another conversation. The person and the AI in the new conversation agree again on the tools to use, and check whether they understand the same definitions. Continuing from a template is kept apart from continuing the content of an earlier task.

## 7. Conclusions passed on to design

- Nodes and relations are definitions of the tools that make the work happen.
- Existing tool definitions are kept, and needed tools are added with new ids.
- New tools are used after the person and the AI agree.
- All history represents changes in the content handled with those tools.
- The last state of each history shows on screen right away.
- The AI recognizes differences by reading the same current result together with the related history, and if needed also checks the screen or playback result. AIC takes on reconstructing results from deltas, and simulation can be used when checking results to come.
- The person or the AI finds differences in results and corrects them, and that correction is the merging process.
- Validation focuses on whether the tools are enough to realize the desired content, and whether results can be looked at together and corrected.
