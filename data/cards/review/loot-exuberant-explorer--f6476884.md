# Loot, Exuberant Explorer

- key: `f6476884-f73f-465f-8e7f-ea312a5b306d`
- status: **supported**
- scenarios: 3 (2 passed)

## Failing scenarios

### Loot, Exuberant Explorer pays for its second ability and resolves

- classified as: `test-wrong`

- `steps[1] (resolveStack)`: the game asked seat 0 for `chooseCards` and the scenario has no answer for it; add a `decide` step

```json
{
  "name": "Loot, Exuberant Explorer pays for its second ability and resolves",
  "card": "f6476884-f73f-465f-8e7f-ea312a5b306d",
  "setup": {
    "players": [
      {
        "battlefield": [
          {
            "card": "f6476884-f73f-465f-8e7f-ea312a5b306d",
            "label": "card"
          },
          {
            "card": "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6"
          },
          {
            "card": "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6"
          },
          {
            "card": "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6"
          },
          {
            "card": "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6"
          },
          {
            "card": "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6"
          },
          {
            "card": "b34bb2dc-c1af-4d77-b0b3-a0fb342a5fc6"
          },
          {
            "card": "68cc5065-0514-4adf-885f-da554e1db00a",
            "label": "mine"
          },
          {
            "card": "95e94dea-5ac0-4d6f-adec-ca147aee861f"
          },
          {
            "card": "17ce2c17-b69b-4ebf-9c3c-c64e771af101"
          },
          {
            "card": "6a381121-9134-489c-8c7e-44be1936b0e2"
          }
        ]
      },
      {
        "battlefield": [
          {
            "card": "68cc5065-0514-4adf-885f-da554e1db00a",
            "label": "foe"
          }
        ]
      }
    ]
  },
  "steps": [
    {
      "kind": "activate",
      "card": "card",
      "ability": 1
    },
    {
      "kind": "resolveStack"
    }
  ],
  "expect": [
    {
      "kind": "tapped",
      "card": "card",
      "tapped": true
    },
    {
      "kind": "stackEmpty"
    }
  ]
}
```
