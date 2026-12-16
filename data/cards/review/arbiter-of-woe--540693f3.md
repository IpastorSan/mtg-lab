# Arbiter of Woe

- key: `540693f3-985c-4a4a-945c-c957c5aad395`
- status: **supported**
- scenarios: 2 (1 passed)

## Failing scenarios

### Arbiter of Woe is cast for its printed cost and resolves

- classified as: `test-wrong`

- `steps[1] (resolveStack)`: the game asked seat 0 for `chooseCards` and the scenario has no answer for it; add a `decide` step

```json
{
  "name": "Arbiter of Woe is cast for its printed cost and resolves",
  "card": "540693f3-985c-4a4a-945c-c957c5aad395",
  "setup": {
    "players": [
      {
        "hand": [
          {
            "card": "540693f3-985c-4a4a-945c-c957c5aad395",
            "label": "card"
          }
        ],
        "battlefield": [
          {
            "card": "56719f6a-1a6c-4c0a-8d21-18f7d7350b68"
          },
          {
            "card": "56719f6a-1a6c-4c0a-8d21-18f7d7350b68"
          },
          {
            "card": "56719f6a-1a6c-4c0a-8d21-18f7d7350b68"
          },
          {
            "card": "56719f6a-1a6c-4c0a-8d21-18f7d7350b68"
          },
          {
            "card": "56719f6a-1a6c-4c0a-8d21-18f7d7350b68"
          },
          {
            "card": "56719f6a-1a6c-4c0a-8d21-18f7d7350b68"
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
      "kind": "cast",
      "card": "card"
    },
    {
      "kind": "resolveStack"
    }
  ],
  "expect": [
    {
      "kind": "zone",
      "card": "card",
      "zone": "battlefield"
    },
    {
      "kind": "stackEmpty"
    }
  ]
}
```
