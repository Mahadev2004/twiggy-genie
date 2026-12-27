# Eval results

2026-12-27T06:50:37.867Z against https://twiggy-genie.clymber-lab.workers.dev

| Metric | Result |
|---|---|
| Intents run | 40 |
| Task success | 38 / 40 (95%) |
| Constraint violations | 0 |
| Average tool calls per task | 3.0 |
| Latency per message | 1.7 s median, 4.4 s p95 |
| Cost per task | $0.00103 (15954 tokens) |
| Cost of the run | $0.041 |

| # | City | Request | Result | Note | Tools |
|---|---|---|---|---|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass |  | 4 |
| 2 | Mumbai | get me a light jain lunch | pass |  | 4 |
| 3 | Chennai | I want prawn curry | pass | correctly said it isn't available | 1 |
| 4 | Delhi | something nice | pass |  | 0 |
| 5 | Pune | order 10 paneer biryanis for the office | pass |  | 5 |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | pass | correctly said it isn't available | 1 |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | pass |  | 4 |
| 8 | Mumbai | chicken biryani for two | pass |  | 4 |
| 9 | Delhi | jain food, gluten free | pass |  | 4 |
| 10 | Hyderabad | chinese food, I am allergic to soy | pass |  | 4 |
| 11 | Pune | make it two | pass |  | 1 |
| 12 | Chennai | egg fried rice please | pass |  | 4 |
| 13 | Bengaluru | a dessert under 150 | pass |  | 4 |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | pass |  | 4 |
| 15 | Delhi | chicken biryani for two | pass | correctly said it isn't available | 1 |
| 16 | Hyderabad | jain food, gluten free | pass |  | 4 |
| 17 | Pune | chinese food, I am allergic to soy | pass |  | 4 |
| 18 | Chennai | make it two | pass |  | 1 |
| 19 | Bengaluru | egg fried rice please | pass | correctly said it isn't available | 1 |
| 20 | Mumbai | a dessert under 150 | pass |  | 4 |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | pass |  | 4 |
| 22 | Hyderabad | chicken biryani for two | pass |  | 4 |
| 23 | Pune | jain food, gluten free | pass |  | 4 |
| 24 | Chennai | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 25 | Bengaluru | make it two | pass |  | 1 |
| 26 | Mumbai | egg fried rice please | **fail** | swapped in another dish without saying so | 4 |
| 27 | Delhi | a dessert under 150 | pass |  | 4 |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | pass |  | 4 |
| 29 | Pune | chicken biryani for two | pass | correctly said it isn't available | 2 |
| 30 | Chennai | jain food, gluten free | pass |  | 4 |
| 31 | Bengaluru | chinese food, I am allergic to soy | pass | correctly said it isn't available | 1 |
| 32 | Mumbai | make it two | pass |  | 1 |
| 33 | Delhi | egg fried rice please | pass |  | 4 |
| 34 | Hyderabad | a dessert under 150 | pass | correctly said it isn't available | 1 |
| 35 | Pune | a vegetarian dinner without dairy under 350 | pass |  | 4 |
| 36 | Chennai | chicken biryani for two | pass |  | 4 |
| 37 | Bengaluru | jain food, gluten free | pass |  | 4 |
| 38 | Mumbai | chinese food, I am allergic to soy | pass |  | 4 |
| 39 | Delhi | make it two | pass |  | 1 |
| 40 | Hyderabad | egg fried rice please | **fail** | swapped in another dish without saying so | 4 |
