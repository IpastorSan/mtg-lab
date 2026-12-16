# Inspiration from Beyond

- key: `be87e410-4302-43ee-b880-56eedf2b3648`
- status: **supported**
- scenarios: 1 (0 passed)

## Failing scenarios

### Inspiration from Beyond is cast for its printed cost and resolves

- classified as: `test-wrong`

- `steps[1] (resolveStack)`: the game asked seat 0 for `chooseCards` and the scenario has no answer for it; add a `decide` step

```json
{
  "name": "Inspiration from Beyond is cast for its printed cost and resolves",
  "card": "be87e410-4302-43ee-b880-56eedf2b3648",
  "setup": {
    "players": [
      {
        "hand": [
          {
            "card": "be87e410-4302-43ee-b880-56eedf2b3648",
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
      "zone": "graveyard"
    },
    {
      "kind": "stackEmpty"
    }
  ]
}
```
