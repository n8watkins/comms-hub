// A voicemail player: play and pause, a scrubber that seeks (the API answers range requests), the time,
// and a speed toggle. Only one recording plays at a time across the app.

import { useEffect, useRef, useState } from "react";
import { formatDuration } from "../lib/format";
import { Icon } from "./icons";

let playing: HTMLAudioElement | null = null;
const SPEEDS = [1, 1.5, 2];

export function AudioPlayer({ src, label, knownSecs, onPlay: played }: { src: string; label: string; knownSecs?: number | null; onPlay?: () => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const playedRef = useRef(played);
  useEffect(() => {
    playedRef.current = played;
  }, [played]);
  const [isPlaying, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState<number>(knownSecs ?? 0);
  const [speed, setSpeed] = useState(1);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const onTime = () => setTime(el.currentTime);
    const onMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
    };
    const onPlay = () => {
      if (playing && playing !== el) playing.pause();
      playing = el;
      setPlaying(true);
      playedRef.current?.();
    };
    const onPause = () => setPlaying(false);
    const onError = () => setFailed(true);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("durationchange", onMeta);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("error", onError);
    return () => {
      el.pause();
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("durationchange", onMeta);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("error", onError);
    };
  }, [src]);

  if (failed) return <p className="vm-why">The recording could not be played. Reload to try again.</p>;

  const toggle = () => {
    const el = audio.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => setFailed(true));
    else el.pause();
  };

  const max = Math.max(duration, 0.1);
  return (
    <div className="player">
      <audio ref={audio} src={src} preload="metadata" />
      <button type="button" className="play" onClick={toggle} aria-label={isPlaying ? `Pause ${label}` : `Play ${label}`}>
        <Icon name={isPlaying ? "pause" : "play"} size={22} />
      </button>
      <div>
        <input
          type="range"
          min={0}
          max={max}
          step={0.1}
          value={Math.min(time, max)}
          aria-label={`Position in ${label}`}
          aria-valuetext={`${formatDuration(time)} of ${formatDuration(duration)}`}
          onChange={(e) => {
            const el = audio.current;
            if (el) el.currentTime = Number(e.target.value);
            setTime(Number(e.target.value));
          }}
        />
        <div className="times">
          <span className="num">{formatDuration(time)}</span>
          <button
            type="button"
            className="speed num"
            aria-label={`Playback speed ${speed} times`}
            onClick={() => {
              const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] ?? 1;
              setSpeed(next);
              if (audio.current) audio.current.playbackRate = next;
            }}
          >
            {speed}x
          </button>
          <span className="num">{formatDuration(duration)}</span>
        </div>
      </div>
    </div>
  );
}
