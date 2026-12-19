// The same collection drives both the server draw and the odds shown by the client.
// IDs are permanent. Keep retired crests available to previous owners.
export const APP_ID = '51840';
export const SKU = 'knossos_crest_v1';
export const CRESTS = Object.freeze(
  [
    ['MINOTAUR', 'Страж лабиринта', 'Labyrinth Keeper', '#edaa5b'],
    ['MEDUSA', 'Взгляд Медузы', 'Gorgon Gaze', '#7ecbbb'],
    ['CERBERUS', 'Пёс Аида', 'Hound of Hades', '#e58267'],
    ['CENTAUR', 'Звезда Хирона', 'Chiron’s Star', '#8bb1e8'],
    ['ERINYA', 'Крыло Эринии', 'Fury’s Wing', '#ca99e1'],
    ['AUTOMATON', 'Бронза Талоса', 'Bronze of Talos', '#e9c878'],
    ['HARPY', 'Песнь гарпии', 'Harpy Song', '#9bcdbb'],
    ['POLYPHEMUS', 'Око циклопа', 'Cyclops Eye', '#e39162'],
  ].map(([id, ru, en, color]) => Object.freeze({ id, ru, en, color })),
);

export function remaining(owned) {
  return CRESTS.filter((c) => !owned.includes(c.id));
}
