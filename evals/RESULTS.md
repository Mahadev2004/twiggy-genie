# Eval results

2026-12-27T06:28:06.385Z against https://twiggy-genie.clymber-lab.workers.dev

| Metric | Result |
|---|---|
| Intents run | 40 |
| Task success | 27 / 40 (68%) |
| Constraint violations | 0 |
| Average tool calls per task | 1.7 |
| Latency per message | 1.8 s median, 3.8 s p95 |
| Cost per task | $0.00070 (10718 tokens) |
| Cost of the run | $0.028 |

| # | City | Request | Result | Note | Tools |
|---|---|---|---|---|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass |  | 4 |
| 2 | Mumbai | get me a light jain lunch | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 3 | Chennai | I want prawn curry | pass | correctly said it isn't available | 2 |
| 4 | Delhi | something nice | **fail** | did not ask a clarifying question | 3 |
| 5 | Pune | order 10 paneer biryanis for the office | pass |  | 5 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 8 | Mumbai | chicken biryani for two | pass |  | 4 |
| 9 | Delhi | jain food, gluten free | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 10 | Hyderabad | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 11 | Pune | make it two | pass |  | 1 |
| 12 | Chennai | egg fried rice please | pass |  | 4 |
| 13 | Bengaluru | a dessert under 150 | pass |  | 4 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 15 | Delhi | chicken biryani for two | pass | correctly said it isn't available | 1 |
| 16 | Hyderabad | jain food, gluten free | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 17 | Pune | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 18 | Chennai | make it two | pass |  | 1 |
| 19 | Bengaluru | egg fried rice please | pass | correctly said it isn't available | 1 |
| 20 | Mumbai | a dessert under 150 | pass | correctly said it isn't available | 1 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 22 | Hyderabad | chicken biryani for two | pass |  | 4 |
| 23 | Pune | jain food, gluten free | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 24 | Chennai | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 25 | Bengaluru | make it two | pass |  | 1 |
| 26 | Mumbai | egg fried rice please | pass | correctly said it isn't available | 1 |
| 27 | Delhi | a dessert under 150 | pass |  | 4 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 29 | Pune | chicken biryani for two | pass | correctly said it isn't available | 1 |
| 30 | Chennai | jain food, gluten free | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 31 | Bengaluru | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 32 | Mumbai | make it two | pass |  | 1 |
| 33 | Delhi | egg fried rice please | pass | correctly said it isn't available | 1 |
| 34 | Hyderabad | a dessert under 150 | pass | correctly said it isn't available | 1 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 36 | Chennai | chicken biryani for two | pass |  | 4 |
| 37 | Bengaluru | jain food, gluten free | **fail** | matching safe dishes exist, but none was offered in the cart | 1 |
| 38 | Mumbai | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 39 | Delhi | make it two | pass |  | 1 |
| 40 | Hyderabad | egg fried rice please | pass | correctly said it isn't available | 1 |
