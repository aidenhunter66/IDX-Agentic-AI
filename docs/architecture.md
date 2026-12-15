```mermaid
flowchart TB
  U([User]) <--> WA[WhatsApp]
  WA <--> OC[OpenClaw + idx-whatsapp plugin]
  OC <--> O{"Orchestrator<br/>routes each message"}

  O --> S[Property Search]
  O --> M[Market Stats]
  O --> R[Recommendations]
  O --> K[RAG Knowledge]
  O --> E[Email Draft]

  S --> RP[(rets_property)]
  M --> CS[(california_sold)]
  R --> RP
  R --> CS
  K --> KI[(Knowledge docs)]
  E -->|user replies 'send'| GM[Gmail]
```