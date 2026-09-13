import { useEffect, useState } from "preact/hooks"
import backdrop from "../assets/color-gradient-backdrop.svg?url"

export function HeroBackdrop() {
  const [values, setValues] = useState([0.5, 0.5, 0.5, 0.5])
  const newValues = () => setValues((values) => values.map(() => Math.random()))
  useEffect(() => {
    newValues()
    const interval = setInterval(newValues, 5000)
    return () => clearInterval(interval)
  }, [])
  const [x, y, dx, dy] = values
  return (
    <img
      className="hero-artwork absolute top-0 left-0 -z-1 hidden aspect-square w-full object-cover transition-[opacity,transform] duration-[5s] ease-in-out sm:block motion-reduce:transform-none! motion-reduce:opacity-100! motion-reduce:transition-none"
      src={backdrop}
      alt=""
      style={{
        transform: `scale(${x * 3 + 2}, ${y * 3 + 2}) translate(${(dx - 0.5) * 50}%, ${(dy - 0.5) * 50}%)`,
      }}
    />
  )
}
