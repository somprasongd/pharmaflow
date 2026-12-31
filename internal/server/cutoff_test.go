package server

import (
	"strings"
	"testing"
	"time"

	"github.com/somprasongd/pharmaflow/api"
)

func TestCutoffPlanThroughHTTP(t *testing.T) {
	c, _ := start(t, api.Spec)
	const path, save = "/api/cutoff-plan", "/api/cutoff-plan/save"
	const first = `{"countMinutes":30,"mode":"cut","times":[{"isOn":true,"minute":1080,"weekdays":[1,2,3]}],"version":0}`
	is := func(scenario string, who *client, method, path, body string, status int, want string) {
		t.Helper()
		if got, text := c.send(t, who, method, path, body); got != status || !strings.Contains(text, want) {
			t.Errorf("%s: %d %s, want %d %s", scenario, got, text, status, want)
		}
	}
	is("PAY-08/S1 nobody saved one", c.as(boss), "GET", path, "", 200, `{"countMinutes":30,"mode":"cut","times":[],"version":0}`)
	is("PAY-08/S8 who may not read it", c.as(helper), "GET", path, "", 403, `"forbidden"`)
	is("PAY-08/S8 who may not save it", c.as(helper), "POST", save, first, 403, `"forbidden"`)
	is("PAY-08/S2", c.as(boss), "POST", save, first, 204, "")
	is("PAY-08/S3 one that is wrong", c.as(boss), "POST", save, strings.Replace(first, "1080", "1440", 1), 422, `"field":"times.0.minute","message":"ชุดที่ 1: ใส่เวลา 00:00 ถึง 23:59"`)
	is("PAY-08/S6 somebody was first", c.as(boss), "POST", save, strings.Replace(first, "1080", "1081", 1), 409, `"changed"`)
	is("PAY-08/S2", c.as(boss), "POST", save, `{"countMinutes":30,"mode":"cut","times":[{"isOn":false,"minute":485,"weekdays":[1,2,3,4,5,6,7]},{"isOn":true,"minute":1080,"weekdays":[7,4]}],"version":1}`, 204, "")
	is("PAY-08/S2", c.as(boss), "POST", save, `{"countMinutes":45,"mode":"remind","times":[],"version":2}`, 204, "")
	is("PAY-08/S2 all of it", c.as(boss), "GET", path, "", 200, `{"countMinutes":45,"mode":"remind","times":[],"version":3}`)
	is("PAY-08/S9 another shop", in(2, 4), "GET", path, "", 200, `"times":[],"version":0}`)

	// The last save first. A set that was changed is one that is gone and one that is new.
	_, text := c.send(t, c.as(boss), "GET", "/api/trace?about=settings", "")
	text = strings.NewReplacer(`{"after":`, "", `,"before":`, "<", `,"isKept":true,"label":"`, " ", `","type":"text"}`, "", `","type":"yesNo"}`, "", `"`, "").Replace(text)
	const minutes = "บอกเจ้าของเมื่อไม่นับเงินเกินกี่นาที"
	for _, want := range []string{
		"[{change:update,fields:[เตือนอย่างเดียว<ตัดยอดเอง เมื่อถึงเวลา,45<30 " + minutes + "],kind:settings,label:การปิดยอด,name:null},{change:delete,fields:[null<08:05 เวลา,null<ทุกวัน วัน,null<false เปิดใช้],kind:settings,label:เวลาปิดยอด,name:null},{change:delete,fields:[null<18:00 เวลา,null<พฤ อา วัน,null<true เปิดใช้],kind:settings,label:เวลาปิดยอด,name:null}]",
		"[{change:delete,fields:[null<18:00 เวลา,null<จ อ พ วัน,null<true เปิดใช้],kind:settings,label:เวลาปิดยอด,name:null},{change:insert,fields:[08:05<null เวลา,ทุกวัน<null วัน,false<null เปิดใช้],kind:settings,label:เวลาปิดยอด,name:null},{change:insert,fields:[18:00<null เวลา,พฤ อา<null วัน,true<null เปิดใช้],kind:settings,label:เวลาปิดยอด,name:null}]",
		"[{change:insert,fields:[ตัดยอดเอง<null เมื่อถึงเวลา,30<null " + minutes + "],kind:settings,label:การปิดยอด,name:null},{change:insert,fields:[18:00<null เวลา,จ อ พ<null วัน,true<null เปิดใช้],kind:settings,label:เวลาปิดยอด,name:null}]",
	} {
		head, rest, isThere := strings.Cut(text, ",device:null,did:[{reason:null,sentence:แก้เวลาปิดยอดของสาขา}],isSystem:false,moreRows:0,rows:"+want+",who:สมมติ เจ้าของ}")
		at, err := time.Parse(time.RFC3339, head[strings.LastIndex(head, "{at:")+4:])
		if !isThere || err != nil || time.Since(at).Abs() > time.Minute {
			t.Fatalf("PAY-08/S10 no %s in what is left of %s", want, text)
		}
		text = rest
	}
}
