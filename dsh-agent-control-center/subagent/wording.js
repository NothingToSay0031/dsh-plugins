/** Update the native routing clauses to describe candidate selection. */
export function extendDelegationWording(definition) {
  definition.description = definition.description.replace(
    ' Omit `provider`, `model`, and `reasoning_effort` to use child defaults, falling back to ',
    ' Omit `capability`, `provider`, and `model` to use the saved default candidate. Without saved routing, use child defaults, falling back to ',
  );
  definition.parameters.properties.reasoning_effort.description =
    'Reasoning effort id for the chosen or default candidate; omit for its saved default. Without saved routing, requires `provider` and `model`; omission uses the model\'s default.';
}

export const discoveryDescription =
  'Inspect subagent model choices. No arguments: providers. `provider`: models. `provider` + `model`: reasoning efforts. '
  + 'With saved routing, lists available, Session-authorized candidates with their numbers, allowed efforts and saved defaults.';
