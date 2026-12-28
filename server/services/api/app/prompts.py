"""The prompts, one a day in this order, starting again from the top when they run out.

Each must be drawable in 60 seconds by someone who "can't draw", and open enough that two
strangers end up drawing it differently.
"""

from datetime import date

EPOCH = date(2026, 1, 1)

PROMPTS = [
    "a cat that is too long",
    "your breakfast, from above",
    "a bus that is late",
    "the moon eating something",
    "a very tired dragon",
    "your house as a face",
    "an umbrella in the wrong weather",
    "a fish that wants to fly",
    "the inside of your bag",
    "a snail in a hurry",
    "a tree that is listening",
    "your phone, but alive",
    "a shoe that lost its pair",
    "the last biscuit",
    "a cloud with a secret",
    "a dog driving",
    "your hand, traced from memory",
    "a mountain made of laundry",
    "a teapot having a bad day",
    "the sound of rain",
    "an octopus doing homework",
    "a chair that wants to leave",
    "the view from your window",
    "a bird wearing a hat",
    "a sandwich too big to eat",
    "the fastest turtle",
    "a ghost who is shy",
    "your favourite fruit, sliced",
    "a robot learning to cook",
    "a key to somewhere",
    "the sun going to sleep",
    "a cow on a bicycle",
    "a plant that bites",
    "your bed in the morning",
    "a whale in a bathtub",
    "the bravest mouse",
    "a lamp with an idea",
    "a pair of glasses that sees too much",
    "a frog king",
    "the thing under the bed",
    "a train going nowhere",
    "a cake for a giant",
    "a spider knitting",
    "your shadow at noon",
    "a balloon escaping",
    "a lighthouse in fog",
    "a horse that is also a sofa",
    "the first snow",
    "a crocodile at the dentist",
    "an ice cream melting fast",
    "a kite stuck in a tree",
    "a bee on its lunch break",
    "your street, from far away",
    "a clock that is running late",
    "a penguin on holiday",
    "a hat full of something",
    "the bottom of the sea",
    "a rocket made of junk",
    "a monster who loves flowers",
    "an elephant hiding",
]


def prompt_for(day: date) -> str:
    return PROMPTS[(day - EPOCH).days % len(PROMPTS)]


# Rooms with friends: quicker, sillier, each drawable in under a minute. A room's rounds use
# them in an order fixed by its code, so no store has to remember a room's prompts.
PARTY = [
    "a pigeon with a job",
    "your teacher as a vegetable",
    "a dinosaur at a wedding",
    "the worst haircut",
    "a car made of food",
    "the moon, but angry",
    "a dog's dream",
    "a vampire at the beach",
    "the inside of a sneeze",
    "a superhero who is very small",
    "a cat stuck somewhere",
    "breakfast for an alien",
    "a sad robot",
    "the world's longest snake",
    "a house on chicken legs",
    "a fish in a suit",
    "your phone's battery at 1%",
    "a monster under a bed, scared",
    "a cloud raining sandwiches",
    "a giraffe in a small car",
    "an angry potato",
    "a wizard's lost hat",
    "a sheep counting people",
    "the sun wearing sunglasses",
    "a tiny volcano",
    "a crab playing guitar",
    "a ghost doing laundry",
    "a pizza with feelings",
    "a bird that can't fly but tries",
    "the scariest chair",
]


def party_prompt(room: str, round_: int) -> str:
    import random

    order = random.Random(room).sample(range(len(PARTY)), len(PARTY))
    return PARTY[order[(round_ - 1) % len(PARTY)]]
