const zones = [
  { depth: '000 M', title: 'A sunlit ocean', description: 'Sunlight reaches this layer, allowing phytoplankton to photosynthesise. Most familiar ocean life lives here.', pressure: '1–20 atm', background: 'linear-gradient(180deg,#246b7a 0%,#164958 27%,#102f40 52%,#091e2c 100%)', light: 1, creature: '✳' },
  { depth: '200 M', title: 'The blue hour', description: 'Only a faint blue glow remains. Many animals migrate through this zone each night to feed near the surface.', pressure: '20–100 atm', background: 'linear-gradient(180deg,#174958,#102f40 55%,#091d2c)', light: .55, creature: '◈' },
  { depth: '1,000 M', title: 'The midnight zone', description: 'Sunlight is gone. Bioluminescence becomes a language: flashes and glowing lures help animals find food and mates.', pressure: '100–400 atm', background: 'linear-gradient(180deg,#102d3b,#091d2b 65%,#06131f)', light: .12, creature: '✧' },
  { depth: '4,000 M', title: 'The abyssal plain', description: 'Near-freezing water and immense pressure surround a vast, quiet seafloor. Life survives on drifting organic matter and chemical energy.', pressure: '400–600 atm', background: 'linear-gradient(180deg,#091d2b,#071522 70%,#050f19)', light: 0, creature: '✺' },
  { depth: '6,000 M', title: 'The hadal trenches', description: 'Deep ocean trenches form the planet’s most extreme marine habitats. Even here, specialised life has found a way to thrive.', pressure: '600–1,100 atm', background: 'linear-gradient(180deg,#071522,#030a12)', light: 0, creature: '✹' }
];

const buttons = [...document.querySelectorAll('.depth-item')];
const visual = document.querySelector('#depthVisual');
function selectZone(index) {
  const zone = zones[index];
  buttons.forEach((button, i) => {
    const active = i === index;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  document.querySelector('#depthReading').textContent = zone.depth;
  document.querySelector('#zoneTitle').textContent = zone.title;
  document.querySelector('#zoneDescription').textContent = zone.description;
  document.querySelector('#zonePressure').textContent = zone.pressure;
  visual.style.background = zone.background;
  visual.querySelector('.depth-sunlight').style.opacity = zone.light;
  visual.querySelector('.depth-beam').style.opacity = zone.light;
  visual.querySelector('.depth-creature').textContent = zone.creature;
  visual.querySelector('.depth-creature').style.textShadow = zone.light ? '0 0 25px #b7ffe8' : '0 0 30px #9ce8dc';
}
buttons.forEach((button, index) => {
  button.addEventListener('click', () => selectZone(index));
  button.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
    selectZone(next);
  });
});
