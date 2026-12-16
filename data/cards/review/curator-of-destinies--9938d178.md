# Curator of Destinies

- key: `9938d178-0ce6-45c0-b317-fd5c54231579`
- status: **supported**
- scenarios: 2 (1 passed)

## Failing scenarios

### Curator of Destinies is cast for its printed cost and resolves

- classified as: `test-wrong`

- `steps[1] (resolveStack)`: the game asked seat 0 for `chooseCards` and the scenario has no answer for it; add a `decide` step

```json
{
  "name": "Curator of Destinies is cast for its printed cost and resolves",
  "card": "9938d178-0ce6-45c0-b317-fd5c54231579",
  "setup": {
    "players": [
      {
        "hand": [
          {
            "card": "9938d178-0ce6-45c0-b317-fd5c54231579",
            "label": "card"
          }
        ],
        "battlefield": [
          {
            "card": "b2c6aa39-2d2a-459c-a555-fb48ba993373"
          },
          {
            "card": "b2c6aa39-2d2a-459c-a555-fb48ba993373"
          },
          {
            "card": "b2c6aa39-2d2a-459c-a555-fb48ba993373"
          },
          {
            "card": "b2c6aa39-2d2a-459c-a555-fb48ba993373"
          },
          {
            "card": "b2c6aa39-2d2a-459c-a555-fb48ba993373"
          },
          {
            "card": "b2c6aa39-2d2a-459c-a555-fb48ba993373"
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
