// Package drugref looks after the central data that comes with the program: drugs and medical
// supplies to copy into the shop's own products, and the drug content. For now it only compares new
// content with what the shop's pharmacist decided. The central tables are there, those of the shop come later (issue 26).
//
// Nothing here says that a drug is safe. Content that no pharmacist of the shop has checked may be
// used, and the program says that it is not checked (ADR 0037).
package drugref
