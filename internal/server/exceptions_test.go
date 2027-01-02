package server

// What the tests of this package let through, apart from the tests, so that make verify shows every change here
// to the owner (gate/S29). Add no list like this anywhere else.

// Each of these answers anybody on the network. A reviewer reads why before one is added.
var open = map[string]string{
	"GET /api/health":          "says that the program and the database work, and their versions",
	"GET /api/first-shop":      "only yes or no: whether there is surely no shop yet, so that the page can say how to make one. With a shop it is always the same (SYS-03/S109)",
	"POST /api/device/sign-in": "there is no other way in. It takes a name and a password, says the same for every wrong one, and is slowed down (SYS-03/S5, S6)",
}

// Each of these answers a device that is signed in, also when it is locked and nobody has said who they are.
var onDevice = map[string]string{
	"GET /api/device":                "names to choose from, and nothing else about anybody (SYS-03/S10)",
	"POST /api/device/unlock":        "nobody has unlocked it yet. It takes the PIN of the person",
	"POST /api/device/sign-out":      "it takes the account of an owner, who need not unlock the device for it (SYS-03/S41)",
	"POST /api/staff/:id/pin":        "who has no PIN cannot unlock. It takes a code from an owner",
	"POST /api/staff/:id/pin-code":   "it takes the account of an owner, who need not unlock the device for it",
	"POST /api/staff/:id/lift-pause": "it takes the account of an owner, who need not unlock the device for it",
	"POST /api/bills":                "a bill that is made has to reach the server, also when nobody stands there. The answer has no cost and nothing of the bill (BIL-01/S14)",
	"POST /api/device/events":        "what happened without a server has to reach it, also when nobody stands there. It opens nothing, and the answer has no name (OFF-01/S191, S200)",
	"POST /api/shift-events":         "money that went in or out without a server has to reach it, also when nobody stands there. The answer has no amount and no name (PAY-03/S12)",
	"POST /api/label-prints":         "labels that were printed without a server have to reach it, also when nobody stands there. The answer has no name and nothing of a label (LBL-04/S13)",
	"POST /api/customers/from-till":  "a customer whom somebody added without a server has to reach it, also when nobody stands there, as a bill names them. It only adds, and the answer has no name. Who knows the key of a file of the same legal entity learns that it is there, and whether a name and phone are those in it. Nothing tells of another legal entity (CUS-02/S41, S44)",
	"POST /api/offline-returns":      "what customers got back without a server has to reach it, also when nobody stands there. The answer has no amount and nothing of the return (BIL-03/S68)",
	"GET /api/sale-set":              "a device has to have what it sells with before somebody unlocks it. No cost, and nothing about staff or customers. It has the name of the legal entity, and its tax number when it is registered for VAT, which for a person is that of the ID card: a tax invoice has to show them, also without the server (OFF-01/S45, S48, S74). It has the whole PromptPay number of each way to pay that is in use, which may be that of an ID card too: the till makes the QR without the server, and whoever scans that reads the number (PAY-02/S8)",
	"GET /api/sale-set/drugs":        "the same device checks drugs without the server too. What is in the products that the shop sells, and central data that is the same in every shop. Nothing about staff or customers (OFF-01/S85)",
	"GET /api/sale-set/customers":    "the same device finds a customer without the server too, and has to have them before the net is away. Only who bought something in this shop or was added in it within 12 months, and of each only the key, the name and the phone: nothing about health, and no bill. The till shows them only to who may see customers, and forgets them after 30 days without the server (CUS-02/S20, S21, S23, S29, S31)",
	"GET /api/sale-set/labels":       "the same device prints labels without the server too. Central data that is the same in every shop, which of it is for what the shop sells, and what the pharmacists of the legal entity wrote to be printed for customers: its labels and its warnings, without who wrote them. No cost, no price, and nothing about staff or customers (OFF-01/S360, S364, LBL-05/S16)",
	"POST /api/sale-set/changes":     "the same, but only what is not as the device has it. It writes nothing (OFF-01/S75)",

	"POST /api/prescription-pictures": "a picture of a prescription comes after its bill, also when nobody stands there. Only one that a prescription of the same device names, and the answer has nothing (POS-07/S172, S173)",
}

// Each of these answers anybody who unlocked the device, without a right, and only about themselves, this device or what the shop prints for its customers.
var onPerson = map[string]string{
	"GET /api/me":                "who you are and what you may do",
	"GET /api/device/offline":    "what unlocks this device without a server, so it is about everybody who can unlock it: names, roles and rights here, and 8 bits that find a typing mistake in a PIN. Which of them is in charge of the shop or stands in, from when until when, and when that was notified, which the gates of a sale go by, but no number of the notice and nobody who left (SYS-04/S9, S10). No hash and no licence number, and not on a locked screen (OFF-01/S168, S169, S170)",
	"GET /api/shop":              "what receipts and labels show. The forms are only in the answer for who may manage the shop (SYS-01/S4)",
	"GET /api/settings":          "how the page looks. The settings of the shop are only in the answer for who may manage the shop (SYS-09/S7)",
	"POST /api/me/pin":           "your own PIN, with the one from before",
	"GET /api/products":          "what the shop has, for the page that sells. No cost, and nothing that only who edits products needs (PRD-01/S7)",
	"GET /api/pending":           "only the kinds of work that the caller has every right for: report leaves out the others with their number (SYS-07/S5)",
	"GET /api/products/:id/lots": "which lot goes first, for who takes it from the shelf. The cost is only there for who may see it (STK-01/S8)",
	"GET /api/product-balances":  "how many the shop has, as GET /api/products/:id/lots tells the same people for one product. Also what that one does not say: how many were sold and not yet received, and whether it was ever received. No cost, no lot, no bill and no other shop (STK-05/S42)",
	"GET /api/expiring-lots":     "for either of two rights, and a contract names only one: the module asks for receive-goods or adjust-stock, as the menu does, and refuses everybody else (STK-04/S7)",
	"GET /api/bills":             "for either of two rights, and a contract names only one: the module asks for sell or view-sales-report and refuses everybody else (BIL-01/S131, S146, S147)",
	"GET /api/bills/:id":         "as GET /api/bills (BIL-01/S131)",
	"GET /api/bills/:id/returns": "as GET /api/bills (BIL-03/S9). What somebody typed as the reason is only in the answer for who may refund (BIL-03/S8)",
	"GET /api/bills/:id/labels":  "as GET /api/bills (LBL-04/S17). A name or an age only for who sells or may see health data (LBL-04/S22), who is in the trace then (LBL-04/S18)",
	"GET /api/shifts":            "for any of three rights, and a contract names only one: the module asks for sell, manage-cash or view-expected-cash and refuses everybody else (PAY-03/S22)",
	"GET /api/shifts/:id":        "as GET /api/shifts (PAY-03/S22). What a device showed to who closed the shift is only there for view-expected-cash (PAY-03/S20)",
	"GET /api/suppliers":         "for either of two rights, and a contract names only one: the module asks for receive-goods or pay-suppliers and refuses everybody else (BUY-03/S14)",
	"GET /api/suppliers/:id":     "as GET /api/suppliers (BUY-03/S14)",
	"POST /api/device/lock":      "ends only what you opened on this device",
	"POST /api/device/active":    "says that you are still there, on this device",

	"GET /api/bills/:id/prescription": "for either of two rights, and a contract names only one: the module asks for view-health or open-health-when-needed, and whether they may open bills, and refuses everybody else, and who gets it is in the trace (POS-07/S140, S141)",

	"POST /api/products/:id/picture/send": "for either of two rights, and a contract names only one: the module asks for receive-goods or count-stock and refuses everybody else. The picture waits, and only who sent it and who may edit products can open it (PRD-01/S78, S79)",
	"GET /api/sent-pictures":              "only the pictures that you sent yourself from this shop, and what became of them (PRD-01/S93)",

	"POST /api/device/color-mode": "light or dark, for this device only and for whoever stands at it (SYS-09/S8)",

	"GET /api/central-items": "for either of two rights, and a contract names only one: the module asks for sell or edit-products and refuses everybody else. Who may not edit products gets only the names, the strength and the form (POS-03/S52)",

	"GET /api/barcode":         "who sells needs it: one product by its code. More than the list of products says: the unit, how many it holds and whether the barcode is confirmed, also for one that is not. What the shop asks for it too. No cost, and nobody's name",
	"GET /api/files/:kind/:id": "not only about themselves: the right depends on the kind, so files.go asks for it, and who has none gets 404 as for no file (files/S22)",
}
