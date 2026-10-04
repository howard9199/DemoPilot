# DemoPilot

## Goal
做出一個讓 Agent 自己閱讀 repo, 執行 deploy, 錄 production demo video 的工具

## Architecture
1. Agent based: 設計上會有一個主導的 orchestrator agent, 底下會有數個不同角色的 subagent, 而每個 agent 有各自的 skill, 以及 MCP.
像是畫面錄影等功能會由寫好的程式以 MCP 來提供給 agent. 而這些 agent 是預先定義好的.

2. modality: 需要具有聲音, 字幕以及畫面, 畫面不僅限於螢幕畫面, 有可能是文字(像是Title Card,Super), 以及過場動畫.

3. interact with human: 要做出一個網站, 讓使用者選擇要 demo 的 repo, 讓使用者可以在每一步驟給 agent 建議做修改, 避免直接產生使用者不滿意的 video.

