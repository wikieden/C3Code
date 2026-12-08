import { MAX_ITEMS } from "./config.js"

export const addItem = (cart, item) => {
  if (cart.length >= MAX_ITEMS) throw new Error(`a cart holds at most ${MAX_ITEMS} items`)
  return [...cart, item]
}
