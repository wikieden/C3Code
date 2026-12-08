import { addItem } from "../src/cart.js"
import { MAX_ITEMS } from "../src/config.js"
import { formatPrice } from "../src/price.js"

let cart = []
for (let i = 0; i < MAX_ITEMS; i++) cart = addItem(cart, `item ${i}`)
let refused = false
try {
  addItem(cart, "one too many")
} catch {
  refused = true
}
if (!refused) throw new Error("the cart took more than MAX_ITEMS items")
if (!/^\d+\.\d\d [A-Z]{3}$/.test(formatPrice(1234))) throw new Error("formatPrice is wrong")
console.log(`ok: MAX_ITEMS ${MAX_ITEMS}, ${formatPrice(1234)}`)
