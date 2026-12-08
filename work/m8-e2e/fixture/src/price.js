import { CURRENCY } from "./config.js"

export const formatPrice = (cents) => `${(cents / 100).toFixed(2)} ${CURRENCY}`
