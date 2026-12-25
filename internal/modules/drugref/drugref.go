// Package drugref looks after the central data that comes with the program: drugs and medical
// supplies to copy into the shop's own products, and the drug content. For now it only compares new
// content with what the shop's pharmacist decided. The tables come later (issue 26).
//
// Nothing here says that a drug is safe, and nothing here is used for a label or a warning
// before the pharmacist of the shop accepts it (ADR 0004).
package drugref
