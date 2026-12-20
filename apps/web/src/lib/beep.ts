/**
 * Un pitido corto para lo que el puesto no puede dejar pasar (una emergencia, alguien que pasó el
 * toque de queda). Si el navegador no deja sonar, queda solo el cartel.
 */
export function beep(frequency = 880, seconds = 0.4): void {
  try {
    const Context =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    const audio = new Context();
    const tone = audio.createOscillator();
    tone.frequency.value = frequency;
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + seconds);
    tone.onended = () => void audio.close();
  } catch {
    // Sin sonido no se pierde nada: el cartel sigue a la vista.
  }
}
